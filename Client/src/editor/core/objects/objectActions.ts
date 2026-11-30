/** What the select/transform tool does to placed objects (Phase 4). The tool's keys, the
 * properties panel, the context menu and the automation commands (`select.*`, `transform.apply`,
 * `objects.*`) all call these, so they are the same action with the same undo label.
 *
 * Every content change is ONE undo step through `Editor.editObjects` (instant actions) or an
 * object stroke (live drags and slider previews: applied as they go, sealed once). The selection
 * and the object clipboard are UI state. No React, no Pixi. */
import type { Editor } from '../Editor';
import { allLayers, findLayer } from '../document/createDocument';
import { compareDrawOrder, layerYSort, newObjectId, type PlacedObject } from '../document/objects';
import type { Layer } from '../document/types';
import type { AABB, Pt } from './geometry';
import { clearObjectSelection, objectSelection, selectedObjects, selectObjects } from './objectSelection';
import { applyStyle, type ObjectStylePatch } from './style';
import { gridNudge } from '../overlay/grid';
import {
  alignObjects,
  boxCentre,
  distributeObjects,
  flipObjects,
  moveObjects,
  objectCentre,
  orderObjects,
  pointInPolygon,
  polygonBounds,
  rotateObjects,
  scaleObjects,
  selectionBounds,
  type AlignMode,
  type AssetLookup,
  type OrderMode,
} from './transform';

export const SELECT_TOOL_ID = 'select';

export function assetLookup(editor: Editor): AssetLookup {
  return (id) => editor.assets.get(id);
}

const plural = (n: number, what = 'object') => `${n} ${what}${n === 1 ? '' : 's'}`;

/** Stamps layers that can be picked from, bottom first. */
export function stampsLayers(editor: Editor): Layer[] {
  return allLayers(editor.doc).filter((l) => l.kind === 'stamps');
}

/** The stamps layer a selection gesture acts on: the active layer when it is a stamps layer,
 * else the current selection's layer, else the topmost stamps layer. */
export function pickLayer(editor: Editor): string | null {
  const a = editor.activeLayer;
  if (a?.kind === 'stamps') return a.id;
  const s = objectSelection(editor).layerId;
  if (s && findLayer(editor.doc, s)) return s;
  const all = stampsLayers(editor);
  return all.length ? all[all.length - 1].id : null;
}

function drawOrder(editor: Editor, layerId: string) {
  const ySort = layerYSort(findLayer(editor.doc, layerId)?.params);
  return (a: PlacedObject, b: PlacedObject) => compareDrawOrder(a, b, ySort);
}

/** The topmost object under (x, y): on `layerId`, or (allLayers) on any visible stamps layer,
 * top layer first. */
export function hitObject(editor: Editor, x: number, y: number, opts: { layerId?: string | null; allLayers?: boolean } = {}): { layerId: string; obj: PlacedObject } | null {
  const layers = opts.allLayers ? stampsLayers(editor).filter((l) => l.visible).reverse() : [opts.layerId ?? pickLayer(editor)].filter((id): id is string => !!id).map((id) => findLayer(editor.doc, id)!).filter(Boolean);
  for (const l of layers) {
    const obj = editor.objectIndex.hitTest(x, y, l.id, drawOrder(editor, l.id));
    if (obj) return { layerId: l.id, obj };
  }
  return null;
}

/** Ids of objects on `layerId` whose rect centre lies inside `box`. */
export function objectsInRect(editor: Editor, layerId: string, box: AABB): string[] {
  const out: string[] = [];
  for (const e of editor.objectIndex.search(box, layerId)) {
    const c = objectCentre(e.obj, editor.assets.get(e.obj.asset));
    if (c.x >= box.minX && c.x <= box.maxX && c.y >= box.minY && c.y <= box.maxY) out.push(e.obj.id);
  }
  return out;
}

/** Ids of objects on `layerId` whose rect centre lies inside the polygon. */
export function objectsInPolygon(editor: Editor, layerId: string, poly: readonly Pt[]): string[] {
  if (poly.length < 3) return [];
  const out: string[] = [];
  for (const e of editor.objectIndex.search(polygonBounds(poly), layerId)) {
    if (pointInPolygon(objectCentre(e.obj, editor.assets.get(e.obj.asset)), poly)) out.push(e.obj.id);
  }
  return out;
}

export function selectAll(editor: Editor, layerId = pickLayer(editor)): number {
  if (!layerId) return 0;
  return selectObjects(editor, layerId, editor.objectsOf(layerId).map((o) => o.id)).size;
}

/** The selection's box, image px. */
export function selectionBox(editor: Editor): AABB | null {
  return selectionBounds(selectedObjects(editor), assetLookup(editor));
}

/** The box of any set of objects, image px. */
export function boxOf(editor: Editor, objs: readonly PlacedObject[]): AABB | null {
  return selectionBounds(objs, assetLookup(editor));
}

function needSelection(editor: Editor): { layerId: string; objs: PlacedObject[] } | null {
  const s = objectSelection(editor);
  const objs = selectedObjects(editor);
  if (!s.layerId || !objs.length) {
    editor.notify('Nothing is selected - click a stamp with the select tool (V).', 'warning');
    return null;
  }
  return { layerId: s.layerId, objs };
}

// ------------------------------------------------------------------------------ transforms

export interface TransformSpec {
  dx?: number;
  dy?: number;
  /** Degrees, clockwise. */
  rotate?: number;
  /** Uniform factor. */
  scale?: number;
  flipX?: boolean;
  flipY?: boolean;
  /** Rotate / scale / flip about this point (default: the selection's box centre). */
  pivot?: Pt;
}

/** Apply a transform to a set (pure): scale, then rotate, then flips, then move. */
export function transformSet(objs: readonly PlacedObject[], spec: TransformSpec, pivot: Pt): PlacedObject[] {
  let out = objs.slice();
  if (spec.scale !== undefined && spec.scale !== 1) out = scaleObjects(out, spec.scale, pivot);
  if (spec.rotate) out = rotateObjects(out, (spec.rotate * Math.PI) / 180, pivot);
  if (spec.flipX) out = flipObjects(out, 'x', pivot);
  if (spec.flipY) out = flipObjects(out, 'y', pivot);
  if (spec.dx || spec.dy) out = moveObjects(out, spec.dx ?? 0, spec.dy ?? 0);
  return out;
}

export function transformLabel(spec: TransformSpec, n: number): string {
  const verbs = [spec.scale !== undefined && spec.scale !== 1 ? 'Scale' : null, spec.rotate ? 'Rotate' : null, spec.flipX || spec.flipY ? 'Flip' : null, spec.dx || spec.dy ? 'Move' : null].filter(Boolean);
  return `${verbs.length === 1 ? verbs[0] : 'Transform'} ${plural(n)}`;
}

/** One-step transform of the selection (keyboard, panel, automation). */
export function transformSelection(editor: Editor, spec: TransformSpec, label?: string): Promise<boolean> {
  const sel = needSelection(editor);
  if (!sel) return Promise.resolve(false);
  const pivot = spec.pivot ?? boxCentre(selectionBounds(sel.objs, assetLookup(editor))!);
  const put = transformSet(sel.objs, spec, pivot);
  return editor.editObjects(sel.layerId, label ?? transformLabel(spec, put.length), { put, remove: [] });
}

/** Arrow keys: 1 px, Shift 10 px, Ctrl one grid cell (Plan/06). */
export function nudgeStep(editor: Editor, shift: boolean, ctrl: boolean): number {
  if (ctrl) return editor.doc.canvas.grid.kind !== 'none' ? editor.doc.canvas.grid.pxPerSquare : 10;
  return shift ? 10 : 1;
}

/** Ctrl+arrow (Plan/06): one grid cell, the grid's way - a square's side, or to the neighbouring
 * hex (overlay/grid.ts `gridNudge`, measured from the selection's centre). 10 px with no grid. */
export function gridNudgeDelta(editor: Editor, dirX: number, dirY: number): Pt {
  const objs = selectedObjects(editor);
  const box = objs.length ? selectionBounds(objs, assetLookup(editor)) : null;
  const c = box ? boxCentre(box) : { x: 0, y: 0 };
  return gridNudge(editor.doc.canvas.grid, c.x, c.y, dirX, dirY) ?? { x: dirX * 10, y: dirY * 10 };
}

export function nudgeSelection(editor: Editor, dx: number, dy: number): Promise<boolean> {
  return transformSelection(editor, { dx, dy }, `Nudge ${plural(selectedObjects(editor).length)}`);
}

export function alignSelection(editor: Editor, mode: AlignMode, to: 'selection' | 'canvas' = 'selection'): Promise<boolean> {
  const sel = needSelection(editor);
  if (!sel) return Promise.resolve(false);
  const target = to === 'canvas' ? { minX: 0, minY: 0, maxX: editor.doc.canvas.width, maxY: editor.doc.canvas.height } : undefined;
  const put = alignObjects(sel.objs, assetLookup(editor), mode, target);
  return editor.editObjects(sel.layerId, `Align ${plural(sel.objs.length)} ${mode}`, { put, remove: [] });
}

export function distributeSelection(editor: Editor, axis: 'x' | 'y'): Promise<boolean> {
  const sel = needSelection(editor);
  if (!sel) return Promise.resolve(false);
  const put = distributeObjects(sel.objs, assetLookup(editor), axis);
  return editor.editObjects(sel.layerId, `Distribute ${plural(sel.objs.length)} ${axis === 'x' ? 'horizontally' : 'vertically'}`, { put, remove: [] });
}

const ORDER_LABEL: Record<OrderMode, string> = { forward: 'Bring forward', backward: 'Send backward', front: 'Bring to front', back: 'Send to back' };

export function orderSelection(editor: Editor, mode: OrderMode): Promise<boolean> {
  const sel = needSelection(editor);
  if (!sel) return Promise.resolve(false);
  const put = orderObjects(sel.objs, editor.objectsOf(sel.layerId), mode);
  return editor.editObjects(sel.layerId, `${ORDER_LABEL[mode]} ${plural(sel.objs.length)}`, { put, remove: [] });
}

// ------------------------------------------------------------------------------ group

export async function groupSelection(editor: Editor): Promise<string | null> {
  const sel = needSelection(editor);
  if (!sel) return null;
  if (sel.objs.length < 2) {
    editor.notify('Select two or more objects to group them.', 'warning');
    return null;
  }
  const group = `g${newObjectId().slice(1)}`;
  const ok = await editor.editObjects(sel.layerId, `Group ${plural(sel.objs.length)}`, { put: sel.objs.map((o) => ({ ...o, group })), remove: [] });
  return ok ? group : null;
}

export function ungroupSelection(editor: Editor): Promise<boolean> {
  const sel = needSelection(editor);
  if (!sel) return Promise.resolve(false);
  const put = sel.objs.filter((o) => o.group).map((o) => {
    const n = { ...o };
    delete n.group;
    return n;
  });
  if (!put.length) {
    editor.notify('Nothing selected is grouped.', 'info');
    return Promise.resolve(false);
  }
  return editor.editObjects(sel.layerId, `Ungroup ${plural(put.length)}`, { put, remove: [] });
}

// ------------------------------------------------------------------------------ delete / copy

export async function deleteSelection(editor: Editor): Promise<number> {
  const sel = needSelection(editor);
  if (!sel) return 0;
  const ok = await editor.editObjects(sel.layerId, `Delete ${plural(sel.objs.length)}`, { put: [], remove: sel.objs.map((o) => o.id) });
  if (ok) clearObjectSelection(editor);
  return ok ? sel.objs.length : 0;
}

interface ObjectClipboard {
  layerId: string;
  objects: PlacedObject[];
  pastes: number;
}
const clipboards = new WeakMap<Editor, ObjectClipboard>();

export function objectClipboard(editor: Editor): { count: number } | null {
  const c = clipboards.get(editor);
  return c ? { count: c.objects.length } : null;
}

/** Copy the selection to the editor's in-memory object clipboard (not an undo step). */
export function copySelection(editor: Editor): number {
  const sel = needSelection(editor);
  if (!sel) return 0;
  clipboards.set(editor, { layerId: sel.layerId, objects: sel.objs.map((o) => ({ ...o })), pastes: 0 });
  editor.emit();
  return sel.objs.length;
}

/** Fresh ids (and fresh group ids, so copies are their own groups), shifted by (dx, dy). */
function cloneSet(objs: readonly PlacedObject[], dx: number, dy: number): PlacedObject[] {
  const groups = new Map<string, string>();
  return objs.map((o) => {
    const n: PlacedObject = { ...o, id: newObjectId(), x: o.x + dx, y: o.y + dy };
    if (o.group) {
      let g = groups.get(o.group);
      if (!g) {
        g = `g${newObjectId().slice(1)}`;
        groups.set(o.group, g);
      }
      n.group = g;
    }
    return n;
  });
}

/** How far a paste / duplicate lands from its source: 20 screen px, in image px. */
function copyOffset(editor: Editor): number {
  return Math.max(1, Math.round(20 / (editor.camera.zoom || 1)));
}

/** Paste the clipboard onto the active stamps layer (else the one it came from), each paste
 * stepping further off the original; the pasted objects become the selection. One undo step.
 * `at` = put the clipboard's box centre there instead. */
export async function pasteClipboard(editor: Editor, at?: Pt): Promise<string[]> {
  const clip = clipboards.get(editor);
  if (!clip) {
    editor.notify('The object clipboard is empty - copy a selection first (Ctrl+C).', 'warning');
    return [];
  }
  const active = editor.activeLayer;
  const layerId = active?.kind === 'stamps' ? active.id : clip.layerId;
  let dx: number;
  let dy: number;
  if (at) {
    const c = boxCentre(selectionBounds(clip.objects, assetLookup(editor))!);
    dx = at.x - c.x;
    dy = at.y - c.y;
  } else {
    clip.pastes++;
    dx = dy = copyOffset(editor) * clip.pastes;
  }
  const put = cloneSet(clip.objects, dx, dy);
  const ok = await editor.editObjects(layerId, `Paste ${plural(put.length)}`, { put, remove: [] });
  if (!ok) return [];
  selectObjects(editor, layerId, put.map((o) => o.id));
  return put.map((o) => o.id);
}

/** Duplicate the selection in place, slightly offset; the copies become the selection. */
export async function duplicateSelection(editor: Editor, dx?: number, dy?: number): Promise<string[]> {
  const sel = needSelection(editor);
  if (!sel) return [];
  const off = copyOffset(editor);
  const put = cloneSet(sel.objs, dx ?? off, dy ?? off);
  const ok = await editor.editObjects(sel.layerId, `Duplicate ${plural(put.length)}`, { put, remove: [] });
  if (!ok) return [];
  selectObjects(editor, sel.layerId, put.map((o) => o.id));
  return put.map((o) => o.id);
}

// ------------------------------------------------------------------------------ style

/** One-step look change on the selection (only the objects that actually change). */
export function styleSelection(editor: Editor, patch: ObjectStylePatch, label?: string): Promise<boolean> {
  const sel = needSelection(editor);
  if (!sel) return Promise.resolve(false);
  const put = sel.objs.map((o) => applyStyle(o, patch)).filter((n, i) => n !== sel.objs[i]);
  if (!put.length) return Promise.resolve(false);
  return editor.editObjects(sel.layerId, label ?? `Restyle ${plural(sel.objs.length)}`, { put, remove: [] });
}

/** A live preview (a slider being dragged, a colour picker open): `begin` snapshots the
 * selection and opens an object stroke; each `update` re-applies a patch to the SNAPSHOT (not
 * cumulatively) live; `commit` seals it as one undo step. */
interface Preview {
  layerId: string;
  label: string;
  originals: PlacedObject[];
}
const previews = new WeakMap<Editor, Preview>();

export function beginStylePreview(editor: Editor, label: string): boolean {
  endStylePreview(editor);
  const sel = needSelection(editor);
  if (!sel) return false;
  // Loud: the properties panel's controls read the objects back while the slider moves.
  if (!editor.beginObjectStroke(sel.layerId, `${label} (${plural(sel.objs.length)})`, { loud: true })) return false;
  previews.set(editor, { layerId: sel.layerId, label, originals: sel.objs });
  return true;
}

/** Keep the open preview if it is the same control's, else seal it and start this one (so a
 * colour picker left open does not get reverted by the next slider). */
export function ensureStylePreview(editor: Editor, label: string): boolean {
  const p = previews.get(editor);
  if (p && p.label === label && editor.objectStroking) return true;
  return beginStylePreview(editor, label);
}

export function updateStylePreview(editor: Editor, patch: ObjectStylePatch): void {
  const p = previews.get(editor);
  if (!p || !editor.objectStroking) return;
  editor.objectStrokeAdd({ put: p.originals.map((o) => applyStyle(o, patch)), remove: [] });
}

export function stylePreviewing(editor: Editor): boolean {
  return previews.has(editor) && editor.objectStroking;
}

export function endStylePreview(editor: Editor): Promise<void> {
  if (!previews.has(editor)) return Promise.resolve();
  previews.delete(editor);
  return editor.endObjectStroke();
}
