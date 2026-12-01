/** The editor-aware half of the palette's picker fields (Plan/11 UI6, ED9a 2; the pure half is
 * `paletteForms.ts`): what "Use the selection" means for each item kind, which item a click on the
 * map picks ("Pick on the map…"), the layers / floors a picker offers, sensible defaults, and the
 * resolver that turns a frozen sentinel ("the selection", "the active layer") into ids when a
 * command runs. Reads the same per-tool selection states and hit tests the canvas uses - nothing
 * here keeps state of its own. No React, no Pixi. */
import type { Editor } from '../Editor';
import { allLayers, findLayer } from '../document/createDocument';
import { docFloors, layerFloor } from '../document/battle';
import type { Layer, LayerKind } from '../document/types';
import type { VectorCollection, VectorItem } from '../document/vector';
import { compareDrawOrder } from '../document/objects';
import { labelUi } from '../labels/labelActions';
import { pathSelection } from '../vector/pathSelection';
import { shapeUi } from '../vector/shapeActions';
import { selectedTerritoryId } from '../vector/regionActions';
import { overlayUi } from '../overlay/overlayActions';
import { traceSelection } from '../overlay/traceActions';
import { pinUi } from '../atlas/pinActions';
import { wallUi } from '../battle/wallUi';
import { lightUi } from '../battle/lightActions';
import { riverUi } from '../tools/riverPick';
import { riverAt, findRiver } from '../procgen/riverEdit';
import { objectSelection } from '../objects/objectSelection';
import { ACTIVE_LAYER, SELECTION, SHOWN_FLOOR, itemNoun, type FormField, type ItemKind, type PickerResolver, type PickerSpec } from './paletteForms';

/** The ids "Use the selection" stands for right now (empty = nothing of that kind selected). */
export function selectionIds(editor: Editor, item: ItemKind): string[] {
  const one = (id: string | null | undefined) => (id ? [id] : []);
  switch (item) {
    case 'label':
      return one(labelUi(editor).selected);
    case 'path':
      return one(pathSelection(editor).id);
    case 'shape':
      return one(shapeUi(editor).selected);
    case 'territory':
      return one(selectedTerritoryId(editor));
    case 'overlay': {
      const o = overlayUi(editor).selected;
      return o ? [o] : one(traceSelection(editor).id);
    }
    case 'trace': {
      const t = traceSelection(editor).id;
      if (t) return [t];
      const o = overlayUi(editor).selected;
      return o && editor.vectorItem('overlays', o)?.kind === 'trace' ? [o] : [];
    }
    case 'pin':
      return one(pinUi(editor).selected);
    case 'wall':
    case 'door': {
      const s = wallUi(editor).selected;
      return s && s.coll === (item === 'wall' ? 'walls' : 'doors') ? [s.id] : [];
    }
    case 'light':
      return one(lightUi(editor).selected);
    case 'river':
      return one(riverUi(editor).selected);
    case 'object':
      return [...objectSelection(editor).ids];
    case 'fitTarget':
      return [...selectionIds(editor, 'path'), ...selectionIds(editor, 'territory')].slice(0, 1);
  }
}

const COLL_OF: Partial<Record<ItemKind, VectorCollection>> = {
  label: 'labels',
  path: 'paths',
  shape: 'shapes',
  territory: 'regions',
  overlay: 'overlays',
  trace: 'overlays',
  pin: 'pins',
  wall: 'walls',
  door: 'doors',
  light: 'lights',
};

function trimmed(text: string, max = 32): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** A readable name for one item: a label's text, a territory's name, else "Wall 3f2a". */
export function itemName(editor: Editor, item: ItemKind, id: string): string {
  const short = id.length > 6 ? id.slice(-4) : id;
  if (item === 'river') return findRiver(editor, id) ? `River ${short}` : `Missing river ${short}`;
  if (item === 'object') {
    for (const l of allLayers(editor.doc)) {
      const o = l.kind === 'stamps' ? editor.objectIndex.get(l.id, id) : undefined;
      if (o) return editor.assets.get(o.asset)?.name ?? `Object ${short}`;
    }
    return `Object ${short}`;
  }
  const colls: VectorCollection[] = item === 'fitTarget' ? ['paths', 'regions'] : [COLL_OF[item]!];
  for (const c of colls) {
    const it = editor.vectorItem(c, id) as (VectorItem & { text?: string; name?: string; kind?: string }) | undefined;
    if (!it) continue;
    if (c === 'labels' && it.text) return `"${trimmed(it.text)}"`;
    if (c === 'regions') return it.name ? `"${trimmed(it.name)}"` : `Territory ${short}`;
    if (c === 'overlays' && it.kind) return `${it.kind === 'scaleBar' ? 'Scale bar' : it.kind.charAt(0).toUpperCase() + it.kind.slice(1)} ${short}`;
    return `${itemNoun(c === 'paths' ? 'path' : item)} ${short}`;
  }
  return `Missing ${itemNoun(item).toLowerCase()} ${short}`;
}

/** The item of `item`'s kind under (x, y) image px - the same hit tests the canvas tools use
 * (VectorIndex, ObjectIndex, the river picker). Hidden layers are skipped. `tol` in image px. */
export function pickItemAt(editor: Editor, item: ItemKind, x: number, y: number, tol: number): string | null {
  const visible = new Set(allLayers(editor.doc).filter((l) => l.visible).map((l) => l.id));
  if (item === 'river') return riverAt(editor, x, y, tol)?.id ?? null;
  if (item === 'object') {
    const layers = allLayers(editor.doc).filter((l) => l.kind === 'stamps' && l.visible);
    for (let i = layers.length - 1; i >= 0; i--) {
      const l = layers[i];
      const hit = editor.objectIndex.hitTest(x, y, l.id, (a, b) => compareDrawOrder(a, b, l.params.ySort !== false));
      if (hit) return hit.id;
    }
    return null;
  }
  const colls: VectorCollection[] = item === 'fitTarget' ? ['paths', 'regions'] : [COLL_OF[item]!];
  for (const coll of colls) {
    const hits = editor.vectorIndex.hitTest(x, y, tol, { coll, layers: visible });
    const hit = hits.find((h) => item !== 'trace' || (h.item as { kind?: string }).kind === 'trace');
    if (hit) return hit.item.id;
  }
  return null;
}

export interface LayerChoice {
  id: string;
  name: string;
  kind: LayerKind;
  active: boolean;
  /** "Floor 2" on a battlemap with several floors. */
  floor: string | null;
}

/** The layers a picker offers: those whose kind the command takes, the active one first, then
 * top of the stack first (the Layers tab's order). */
export function layerChoices(editor: Editor, kinds: readonly LayerKind[] | null): LayerChoice[] {
  const floors = docFloors(editor.doc);
  const floorName = (l: Layer) => (floors.length > 1 ? (floors.find((f) => f.id === layerFloor(editor.doc, l))?.name ?? null) : null);
  const list = allLayers(editor.doc)
    .filter((l) => !kinds || kinds.includes(l.kind))
    .reverse()
    .map((l) => ({ id: l.id, name: l.name, kind: l.kind, active: l.id === editor.activeLayerId, floor: floorName(l) }));
  return [...list.filter((l) => l.active), ...list.filter((l) => !l.active)];
}

export function floorChoices(editor: Editor): Array<{ id: string; name: string; active: boolean }> {
  const active = editor.activeFloorId;
  return docFloors(editor.doc).map((f) => ({ id: f.id, name: f.name, active: f.id === active }));
}

/** What a picker field starts on: the selection when one exists, the active layer when the
 * command can take it (else the first layer it can), the shown floor, the map's theme, the active
 * tool. Optional pickers start empty - the command's own default. */
export function pickerDefault(editor: Editor, field: FormField): unknown {
  const p = field.picker as PickerSpec;
  if (!field.required && p.type !== 'item') return '';
  switch (p.type) {
    case 'item':
      if (!field.required) return '';
      return selectionIds(editor, p.item).length ? SELECTION : '';
    case 'layer': {
      const choices = layerChoices(editor, p.kinds);
      if (choices[0]?.active) return ACTIVE_LAYER;
      return choices[0]?.id ?? '';
    }
    case 'floor':
      return SHOWN_FLOOR;
    case 'theme':
      return editor.doc.themeId ?? '';
    case 'tool':
      return editor.activeToolId ?? '';
    case 'materials':
    case 'artStyles':
      return [];
    default:
      return '';
  }
}

/** Sentinel -> value for this editor, now. */
export function createPickerResolver(editor: Editor): PickerResolver {
  return (field, sentinel) => {
    const p = field.picker;
    if (sentinel === SELECTION && p?.type === 'item') {
      const ids = selectionIds(editor, p.item);
      if (!ids.length) return { error: `No ${itemNoun(p.item).toLowerCase()} is selected` };
      return { value: p.multiple ? ids : ids[0] };
    }
    if (sentinel === ACTIVE_LAYER) {
      const id = editor.activeLayerId;
      const layer = id ? findLayer(editor.doc, id) : undefined;
      if (!layer) return { error: 'No layer is active' };
      if (p?.type === 'layer' && p.kinds && !p.kinds.includes(layer.kind)) return { error: `The active layer "${layer.name}" is not a ${p.kinds.join(' / ')} layer` };
      return { value: layer.id };
    }
    if (sentinel === SHOWN_FLOOR) return { value: editor.activeFloorId };
    return { error: 'Not available here' };
  };
}
