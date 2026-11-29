/** Battlemap floors (Phase 7, decided 2026-11-29): add / rename / delete / reorder, each ONE undo
 * step through `Editor.patch` (or `deleteLayersWith` for a delete, which takes the floor's layers
 * and every tile, object and vector item on them along).
 *
 * `doc.floors` is the order and the names; `layer.floor` names a layer's floor and an omitted one
 * means "the first floor". So any edit that could change WHICH floor is first (a reorder, deleting
 * the first) first writes every layer's floor explicitly, in the same step - otherwise the
 * omitted-floor layers would silently move with the first slot.
 *
 * Map-wide layers that can't be deleted (land, freshwater) are moved to the remaining first floor
 * instead of being deleted with theirs. Pure apart from the editor calls; `floors.test.ts`. */
import type { Editor } from '../Editor';
import type { Path } from '../commands/commands';
import { docFloors, layerFloor, type FloorSpec } from '../document/battle';
import { makeLayer } from '../document/createDocument';
import type { Layer, LayerGroup, MapProjectDoc } from '../document/types';

/** Layers that are never deleted with a floor (Editor.deleteLayer refuses them too). */
const UNDELETABLE = new Set(['land', 'freshwater']);

export const MAX_FLOORS = 32;

export interface FloorInfo extends FloorSpec {
  index: number;
  layerCount: number;
  active: boolean;
}

export function listFloors(editor: Editor): FloorInfo[] {
  const doc = editor.doc;
  const active = editor.activeFloorId;
  const counts = new Map<string, number>();
  for (const g of doc.groups) for (const l of g.layers) counts.set(layerFloor(doc, l), (counts.get(layerFloor(doc, l)) ?? 0) + 1);
  return docFloors(doc).map((f, index) => ({ ...f, index, layerCount: counts.get(f.id) ?? 0, active: f.id === active }));
}

/** A floor id not used yet: f1, f2, ... */
export function nextFloorId(floors: readonly FloorSpec[]): string {
  const used = new Set(floors.map((f) => f.id));
  for (let i = 1; ; i++) if (!used.has(`f${i}`)) return `f${i}`;
}

/** A default name for the floor added after `floors`. */
export function defaultFloorName(floors: readonly FloorSpec[]): string {
  const names = new Set(floors.map((f) => f.name.toLowerCase()));
  for (let i = floors.length + 1; ; i++) {
    const n = `Floor ${i}`;
    if (!names.has(n.toLowerCase())) return n;
  }
}

/** Every layer's floor written out (what makes a reorder or a first-floor delete safe). */
function explicitGroups(doc: Pick<MapProjectDoc, 'groups' | 'floors'>, reassign?: (l: Layer, floor: string) => string): LayerGroup[] {
  return doc.groups.map((g) => ({ ...g, layers: g.layers.map((l) => {
    const f = layerFloor(doc, l);
    const floor = reassign ? reassign(l, f) : f;
    return l.floor === floor ? l : { ...l, floor };
  }) }));
}

function groupChanges(before: readonly LayerGroup[], after: readonly LayerGroup[]): Array<{ path: Path; value: unknown }> {
  const out: Array<{ path: Path; value: unknown }> = [];
  after.forEach((g, gi) => {
    const prev = before[gi];
    if (!prev || prev.layers.length !== g.layers.length || g.layers.some((l, i) => l !== prev.layers[i])) out.push({ path: ['groups', gi, 'layers'], value: g.layers });
  });
  return out;
}

function requireBattlemap(editor: Editor): void {
  if (editor.doc.mode !== 'battlemap') throw new Error('Floors are a battlemap feature.');
}

/** Add a floor after the last one (with its own Walls and Lights layers) and show it. */
export async function addFloor(editor: Editor, name?: string): Promise<FloorSpec> {
  requireBattlemap(editor);
  const doc = editor.doc;
  const floors = docFloors(doc);
  if (floors.length >= MAX_FLOORS) throw new Error(`A map has at most ${MAX_FLOORS} floors.`);
  const floor: FloorSpec = { id: nextFloorId(floors), name: (name ?? '').trim().slice(0, 80) || defaultFloorName(floors) };
  // Like a new battlemap: a floor starts with walls and lights ready to draw on.
  const groups = explicitGroups(doc).map((g) => {
    if (g.id === 'effects') return { ...g, layers: [...g.layers, { ...makeLayer('lights', 'Lights'), floor: floor.id }] };
    if (g.id === 'overlay') return { ...g, layers: [...g.layers, { ...makeLayer('walls', 'Walls'), floor: floor.id }] };
    return g;
  });
  await editor.patch(`Add floor "${floor.name}"`, [{ path: ['floors'], value: [...floors, floor] }, ...groupChanges(doc.groups, groups)]);
  editor.setActiveFloor(floor.id);
  return floor;
}

export async function renameFloor(editor: Editor, floorId: string, name: string): Promise<void> {
  requireBattlemap(editor);
  const floors = docFloors(editor.doc);
  const i = floors.findIndex((f) => f.id === floorId);
  if (i < 0) throw new Error(`No floor ${floorId}.`);
  const clean = name.trim().slice(0, 80);
  if (!clean) throw new Error('A floor needs a name.');
  if (clean === floors[i].name) return;
  const next = floors.map((f) => (f.id === floorId ? { ...f, name: clean } : f));
  await editor.patch(`Rename floor to "${clean}"`, [{ path: ['floors'], value: next }]);
}

/** Move a floor to `toIndex` in the list (the send order: map_floors sort_order). */
export async function moveFloor(editor: Editor, floorId: string, toIndex: number): Promise<void> {
  requireBattlemap(editor);
  const doc = editor.doc;
  const floors = [...docFloors(doc)];
  const from = floors.findIndex((f) => f.id === floorId);
  if (from < 0) throw new Error(`No floor ${floorId}.`);
  const to = Math.max(0, Math.min(floors.length - 1, Math.round(toIndex)));
  if (to === from) return;
  const [f] = floors.splice(from, 1);
  floors.splice(to, 0, f);
  const groups = explicitGroups(doc);
  await editor.patch(`Move floor "${f.name}"`, [{ path: ['floors'], value: floors }, ...groupChanges(doc.groups, groups)]);
}

/** Delete a floor, its layers and everything on them - ONE undo step. Refuses the last floor. The
 * map's copy of the floor (if it was sent) is never deleted: the send dialog lists it as kept. */
export async function removeFloor(editor: Editor, floorId: string): Promise<void> {
  requireBattlemap(editor);
  const doc = editor.doc;
  const floors = docFloors(doc);
  const floor = floors.find((f) => f.id === floorId);
  if (!floor) throw new Error(`No floor ${floorId}.`);
  if (floors.length <= 1) throw new Error('A map needs at least one floor.');
  const remaining = floors.filter((f) => f.id !== floorId);
  const fallback = remaining[0].id;
  const doomed: string[] = [];
  // Every layer explicit, the floor's undeletable layers moved to the remaining first floor.
  const groups = explicitGroups(doc, (l, f) => (f === floorId && UNDELETABLE.has(l.kind) ? fallback : f)).map((g) => ({
    ...g,
    layers: g.layers.filter((l) => {
      if (l.floor !== floorId) return true;
      doomed.push(l.id);
      return false;
    }),
  }));
  if (editor.activeFloorId === floorId) editor.setActiveFloor(fallback);
  await editor.deleteLayersWith(doomed, `Delete floor "${floor.name}"`, [{ path: ['floors'], value: remaining }, ...groupChanges(doc.groups, groups)]);
}

/** Show the next (+1) / previous (-1) floor; returns the floor shown. Wraps around. */
export function stepFloor(editor: Editor, dir: 1 | -1): string {
  const floors = docFloors(editor.doc);
  const i = floors.findIndex((f) => f.id === editor.activeFloorId);
  const next = floors[(i + dir + floors.length) % floors.length];
  editor.setActiveFloor(next.id);
  return next.id;
}

/** The layers the layers panel lists: the shown floor's (an atlas has one implicit floor). */
export function layersOnActiveFloor(editor: Editor, layers: readonly Layer[]): Layer[] {
  if (!editor.doc.floors?.length) return [...layers];
  const active = editor.activeFloorId;
  return layers.filter((l) => layerFloor(editor.doc, l) === active);
}

