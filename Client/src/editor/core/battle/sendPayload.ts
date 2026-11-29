/** Building the "Send to campaign map" / "Save to library" request from the document and the
 * floor renders (Phase 7, Plan/05 §5.1). Pure; `sendPayload.test.ts`.
 *
 * Geometry comes from `sendGeometry` (the grid-alignment proof is in battle.test.ts), the walls /
 * doors / lighting from `floorBattleData` - both written by the lead. This only joins them per
 * floor, plus the library tag dialog's pre-fill and the send dialog's floor plan. */
import type { ApiMapFloor } from '../../../api/types';
import type { ApiSendFloor, SendChoice } from '../../../api/resources/battlemapSend';
import { docFloors, filterParams, floorAmbient, layerFloor, type FloorSpec } from '../document/battle';
import type { MapProjectDoc } from '../document/types';
import { SEND_DEFAULT_GRID_SIZE, sendGeometry } from './sendMath';
import { floorBattleData } from './toMapFloor';

export interface FloorRender {
  assetId: string;
  width: number;
  height: number;
}

type SendDoc = Pick<MapProjectDoc, 'canvas' | 'groups' | 'floors' | 'walls' | 'doors' | 'lights'>;

/** One floor of the request. `exportScale` = rendered px / editor px (1 = full size). */
export function sendFloor(doc: SendDoc, floor: FloorSpec, index: number, render: FloorRender, gridSize = SEND_DEFAULT_GRID_SIZE, exportScale = 1, choice: SendChoice = 'auto'): ApiSendFloor {
  const geo = sendGeometry(render.width, render.height, doc.canvas.grid, gridSize, exportScale);
  const data = floorBattleData(doc, floor.id, exportScale);
  const out: ApiSendFloor = {
    editor_floor_id: floor.id,
    name: floor.name,
    sort_order: index,
    asset_id: render.assetId,
    width: render.width,
    height: render.height,
    authored_stage: geo.authoredStage,
    walls: data.walls,
    doors: data.doors,
    lighting: data.lighting,
  };
  if (choice !== 'auto') out.choice = choice;
  return out;
}

/** Every floor, in document order (= map sort_order). Floors without a render are skipped. */
export function sendFloors(doc: SendDoc, renders: ReadonlyMap<string, FloorRender>, opts: { gridSize?: number; exportScale?: number; choices?: Readonly<Record<string, SendChoice>> } = {}): ApiSendFloor[] {
  const out: ApiSendFloor[] = [];
  docFloors(doc).forEach((f, i) => {
    const r = renders.get(f.id);
    if (r) out.push(sendFloor(doc, f, i, r, opts.gridSize ?? SEND_DEFAULT_GRID_SIZE, opts.exportScale ?? 1, opts.choices?.[f.id] ?? 'auto'));
  });
  return out;
}

/** The send dialog's floor list: each editor floor -> the map floor it updates (or new), plus the
 * floors only on the map (kept untouched). */
export interface FloorPlanRow {
  floorId: string;
  name: string;
  mapFloorId: string | null;
  mapFloorName: string | null;
  unreviewedWalls: number;
  walls: number;
  doors: number;
  lights: number;
}

export function floorPlan(doc: SendDoc, mapFloors: readonly Pick<ApiMapFloor, 'id' | 'name' | 'raw_data'>[]): { rows: FloorPlanRow[]; keptOnMap: { id: string; name: string }[] } {
  const byKey = new Map<string, Pick<ApiMapFloor, 'id' | 'name'>>();
  for (const f of mapFloors) {
    const key = f.raw_data && typeof f.raw_data === 'object' ? (f.raw_data as Record<string, unknown>).editorFloorId : undefined;
    if (typeof key === 'string' && !byKey.has(key)) byKey.set(key, f);
  }
  const used = new Set<string>();
  const rows = docFloors(doc).map((f) => {
    const m = byKey.get(f.id) ?? null;
    if (m) used.add(m.id);
    const d = floorBattleData(doc, f.id);
    return { floorId: f.id, name: f.name, mapFloorId: m?.id ?? null, mapFloorName: m?.name ?? null, unreviewedWalls: d.unreviewedWalls, walls: d.walls.length, doors: d.doors.length, lights: d.lighting.lights.length };
  });
  return { rows, keptOnMap: mapFloors.filter((f) => !used.has(f.id)).map((f) => ({ id: f.id, name: f.name })) };
}

// ------------------------------------------------------------------------------ library tags

/** Size bucket by area in squares: up to 20x20 small, up to 40x40 medium, else large. */
export function sizeTag(doc: Pick<MapProjectDoc, 'canvas'>): string {
  const g = doc.canvas.grid;
  const squares = (doc.canvas.width / Math.max(1, g.pxPerSquare)) * (doc.canvas.height / Math.max(1, g.pxPerSquare));
  return squares <= 400 ? 'size:small' : squares <= 1600 ? 'size:medium' : 'size:large';
}

/** The library tags the document itself implies (the tag dialog pre-fills them, the DM edits):
 * floors (single / multi), size, and light from the night filters and lights. */
export function suggestedLibraryTags(doc: SendDoc): string[] {
  const floors = docFloors(doc);
  const tags = [floors.length > 1 ? 'floors:multi' : 'floors:single', sizeTag(doc)];
  let ambient = 0;
  for (const f of floors) ambient = Math.max(ambient, floorAmbient(doc, f.id));
  const lightLayers = new Set<string>();
  for (const g of doc.groups) for (const l of g.layers) if (l.kind === 'lights' && l.visible) lightLayers.add(l.id);
  const lights = doc.lights.filter((l) => lightLayers.has(l.layer));
  if (ambient >= 0.5 && lights.length) tags.push('light:dark');
  else if (ambient > 0) tags.push('light:night');
  else tags.push('light:day');
  if (lights.some((l) => l.flicker === 'pulse')) tags.push('light:magical');
  return tags;
}

/** Layer ids on `floorId` that are editor-only and never part of the picture (walls, lights,
 * pins): the send render hides them along with the other floors (the scene already leaves
 * trace / measure / pins out of every region render). */
export function editorOnlyLayerIds(doc: Pick<MapProjectDoc, 'groups' | 'floors'>): string[] {
  const out: string[] = [];
  for (const g of doc.groups) for (const l of g.layers) if (l.kind === 'walls' || l.kind === 'lights' || l.kind === 'pins') out.push(l.id);
  return out;
}

/** Layers a floor's render hides: the other floors, everything editor-only, and the NIGHT
 * filters - night becomes the floor's ambient darkness on the play map (`floorAmbient`, sent in
 * `lighting`), so lights can cut through it there; baking it in too would darken twice. Mist,
 * underwater, vignette and grade ARE baked. GM-only layers stay (the campaign map is the GM's;
 * players get the player filter on read). The scene hides each layer through
 * `EditorScene.layerContainers`, so a renderer must register its containers there. */
export function hiddenForFloorRender(doc: Pick<MapProjectDoc, 'groups' | 'floors'>, floorId: string): Set<string> {
  const hidden = new Set(editorOnlyLayerIds(doc));
  for (const g of doc.groups)
    for (const l of g.layers) {
      if (layerFloor(doc, l) !== floorId) hidden.add(l.id);
      else if (l.kind === 'filter' && filterParams(l).filter === 'night') hidden.add(l.id);
    }
  return hidden;
}
