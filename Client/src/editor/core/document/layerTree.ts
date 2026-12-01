/** The Layers tab as a tree: its rows, its focus maths and its counts (UI3, Plan/11 §3.4 "Layers
 * tab" and §3.11 "Layer panel keyboard"; closes ED9a 13 / 06 U10 / U12).
 *
 * Pure on purpose. The panel is a `role="tree"` with a roving tabindex, and the arrow-key rules
 * (which row is next, what Left does on a collapsed group, which group Alt+3 jumps to) are exactly
 * the kind of logic that is painful to verify by clicking and trivial to verify in node - so none
 * of it lives in the component. No React, no Pixi; `Editor` is imported as a TYPE only, so the two
 * visibility helpers at the bottom cost the test no runtime import.
 *
 * The on-screen order is the panel's historical one and must stay: the TOP of the list draws on
 * top, so groups and the layers inside them are listed in reverse draw order.
 *
 * Which layers a group shows is the CALLER's business (`ShownFilter`): on a battlemap the panel
 * lists the shown floor's layers only (battle/floors.ts `layersOnActiveFloor`), and this module
 * must not know about floors. `layerTree.test.ts`. */
import { GROUP_LABELS, GROUP_ORDER, type Layer, type LayerGroup, type LayerGroupId, type LayerKind, type MapProjectDoc } from './types';
import { COLLECTION_LAYER_KIND, VECTOR_COLLECTIONS, type VectorItem } from './vector';
import type { Editor } from '../Editor';

/** Which of a group's layers the panel is showing (the battlemap floor filter, or all of them). */
export type ShownFilter = (group: LayerGroup) => readonly Layer[];

export interface LayerTreeRow {
  kind: 'group' | 'layer';
  /** Unique within the tree: `group:<id>` for a header, the layer id for a layer. */
  id: string;
  groupId: LayerGroupId;
  /** What the row reads: the group's label, or the layer's name. */
  label: string;
  /** 0 for a group header, 1 for a layer under it. */
  depth: number;
  layer?: Layer;
  /** Layer rows: the index in `group.layers` - what `Editor.moveLayer` takes. Counts layers on
   * OTHER floors too, because the document's order does. */
  index?: number;
  /** Layer rows: how many layers the group holds, so the move bounds are the document's. */
  groupSize?: number;
  /** Group rows: collapsed right now (`aria-expanded={!collapsed}`). */
  collapsed?: boolean;
}

/** A group header's row id. Prefixed so it can never collide with a layer id. */
export function groupRowId(id: LayerGroupId): string {
  return `group:${id}`;
}

/** The rows the panel renders, in on-screen order: the top group first, each header followed by
 * its layers (unless it is collapsed), top-most layer first. Empty groups are hidden, as they
 * always were. */
export function buildLayerTree(doc: MapProjectDoc, shown: ShownFilter, collapsed: ReadonlySet<LayerGroupId> = new Set()): LayerTreeRow[] {
  const rows: LayerTreeRow[] = [];
  for (const group of [...doc.groups].reverse()) {
    const layers = shown(group);
    if (!layers.length) continue;
    const isCollapsed = collapsed.has(group.id);
    rows.push({ kind: 'group', id: groupRowId(group.id), groupId: group.id, label: GROUP_LABELS[group.id], depth: 0, collapsed: isCollapsed });
    if (isCollapsed) continue;
    for (const layer of [...layers].reverse()) {
      rows.push({ kind: 'layer', id: layer.id, groupId: group.id, label: layer.name, depth: 1, layer, index: group.layers.indexOf(layer), groupSize: group.layers.length });
    }
  }
  return rows;
}

export function findRow(rows: readonly LayerTreeRow[], id: string | null): LayerTreeRow | null {
  return (id && rows.find((r) => r.id === id)) || null;
}

/** The row `delta` steps from `currentId`, clamped at both ends (never wraps - wrapping in a tree
 * loses people). With no current row, the first one. Null only when the tree is empty. */
export function moveFocus(rows: readonly LayerTreeRow[], currentId: string | null, delta: number): string | null {
  if (!rows.length) return null;
  const at = rows.findIndex((r) => r.id === currentId);
  if (at < 0) return rows[0].id;
  return rows[Math.max(0, Math.min(rows.length - 1, at + delta))].id;
}

/** What Left / Right do: collapse or expand a group, or step between a layer and its header.
 * Null = nothing to do (the key still counts as handled, so it never reaches the canvas). */
export type LayerTreeMove = { type: 'focus'; id: string } | { type: 'collapse'; groupId: LayerGroupId } | { type: 'expand'; groupId: LayerGroupId } | null;

export function horizontalMove(rows: readonly LayerTreeRow[], currentId: string | null, dir: -1 | 1): LayerTreeMove {
  const row = findRow(rows, currentId);
  if (!row) return null;
  if (dir < 0) {
    // On a group: collapse it; already collapsed, stay put (there is no parent above a group).
    if (row.kind === 'group') return row.collapsed ? null : { type: 'collapse', groupId: row.groupId };
    return { type: 'focus', id: groupRowId(row.groupId) };
  }
  if (row.kind !== 'group') return null;
  if (row.collapsed) return { type: 'expand', groupId: row.groupId };
  // Expanded already: step into the group, like any tree.
  const first = rows[rows.indexOf(row) + 1];
  return first && first.kind === 'layer' ? { type: 'focus', id: first.id } : null;
}

/** Alt+1..8 (Plan/06 §2): the groups numbered in ON-SCREEN order, i.e. GROUP_ORDER reversed, so
 * Alt+1 is the top group. Null when that group has nothing on this floor and so is not listed. */
export function groupRowByNumber(rows: readonly LayerTreeRow[], n: number): string | null {
  const id = [...GROUP_ORDER].reverse()[n - 1];
  if (!id) return null;
  const row = rows.find((r) => r.kind === 'group' && r.groupId === id);
  return row ? row.id : null;
}

/** The `(12)` in wireframe W5: how many THINGS a layer holds, or null for a raster layer, whose
 * content is pixels and has no meaningful count. Stamps count objects; a vector layer counts the
 * items of every collection that lives on its kind (a paths layer = paths + shapes, a walls layer
 * = walls + doors - COLLECTION_LAYER_KIND is the one place that mapping is written down). */
export function layerItemCount(doc: MapProjectDoc, layer: Layer): number | null {
  if (layer.kind === 'stamps') return doc.objects[layer.id]?.length ?? 0;
  let total = 0;
  let any = false;
  for (const coll of VECTOR_COLLECTIONS) {
    if ((COLLECTION_LAYER_KIND[coll] as LayerKind) !== layer.kind) continue;
    any = true;
    for (const item of (doc[coll] ?? []) as readonly VectorItem[]) if (item.layer === layer.id) total++;
  }
  return any ? total : null;
}

/** Land and freshwater are the map's own layers: `Editor.deleteLayer` refuses them with its own
 * notice, and the panel has never offered to move or delete them. Unexplored and elevation are
 * one-per-map too (`Editor.addLayer` refuses a second), but deleting one has always been allowed
 * - `ensureUnexploredLayer` / `ensureElevationLayer` put it back - so this keeps that. */
export function canDeleteLayer(layer: Layer): boolean {
  return layer.kind !== 'land' && layer.kind !== 'freshwater';
}

export function canMoveLayer(doc: MapProjectDoc, layer: Layer): boolean {
  if (!canDeleteLayer(layer)) return false;
  const group = doc.groups.find((g) => g.layers.some((l) => l.id === layer.id));
  return !!group && group.layers.length > 1;
}

const KIND_NOUNS: Record<LayerKind, string> = {
  land: 'land',
  freshwater: 'freshwater',
  texturePaint: 'texture',
  colourPaint: 'colour',
  stamps: 'stamps',
  paths: 'paths',
  regions: 'regions',
  labels: 'labels',
  filter: 'filter',
  lights: 'lights',
  walls: 'walls',
  overlays: 'overlays',
  pins: 'pin group',
  unexplored: 'unexplored',
  elevation: 'elevation',
  grid: 'grid',
  frame: 'frame',
  trace: 'trace',
};

/** W5's subtitle: "PLACES (labels layer)". A pin group is already a noun, so it is not called a
 * "pin group layer". */
export function layerKindLabel(kind: LayerKind): string {
  return kind === 'pins' ? 'pin group' : `${KIND_NOUNS[kind]} layer`;
}

// ------------------------------------------------------------------ show only / show all (U10)

export interface VisibilityChange {
  id: string;
  visible: boolean;
}

/** "Show only this layer": every OTHER listed layer hidden, this one shown. Scoped to what the
 * panel lists, so on a battlemap the other floors' layers are left alone - hiding a layer the DM
 * cannot even see would be a change they could not find again. Only real changes are returned. */
export function showOnlyChanges(doc: MapProjectDoc, layerId: string, shown: ShownFilter): VisibilityChange[] {
  const out: VisibilityChange[] = [];
  for (const group of doc.groups) {
    for (const layer of shown(group)) {
      const visible = layer.id === layerId;
      if (layer.visible !== visible) out.push({ id: layer.id, visible });
    }
  }
  return out;
}

export function showAllChanges(doc: MapProjectDoc, shown: ShownFilter): VisibilityChange[] {
  const out: VisibilityChange[] = [];
  for (const group of doc.groups) for (const layer of shown(group)) if (!layer.visible) out.push({ id: layer.id, visible: true });
  return out;
}

/** Apply a batch of visibility changes as ONE undo step (U4) - the texturePaintActions idiom:
 * open a history group only when nothing else already has one open. */
async function applyVisibility(editor: Editor, changes: readonly VisibilityChange[], label: string): Promise<number> {
  if (!changes.length) return 0;
  const own = !editor.history.grouping;
  if (own) editor.history.beginGroup({ label });
  try {
    for (const c of changes) await editor.setLayer(c.id, { visible: c.visible }, label);
  } finally {
    if (own) await editor.history.endGroup();
  }
  return changes.length;
}

/** Alt+click on the eye, and the context menu's item: both run this (Plan/11 §3.11). */
export function showOnlyLayer(editor: Editor, layerId: string, shown: ShownFilter, name: string): Promise<number> {
  return applyVisibility(editor, showOnlyChanges(editor.doc, layerId, shown), `Show only "${name}"`);
}

export function showAllLayers(editor: Editor, shown: ShownFilter): Promise<number> {
  return applyVisibility(editor, showAllChanges(editor.doc, shown), 'Show all layers');
}
