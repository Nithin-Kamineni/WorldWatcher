/** The editor document -> one play-map floor's walls, doors and lighting (Phase 7, Plan/05 §5.1).
 *
 * A copy, not a conversion: walls and doors are already the play map's shape in image px
 * (types/fog.ts); this only picks the floor's items and strips the editor's own fields (`layer`,
 * `candidate`). Lights keep their id, so a re-send's merge can match them. Pure; `battle.test.ts`.
 *
 *  - Walls / doors: every `walls` layer on the floor, shown or hidden (a hidden walls layer is the
 *    DM decluttering the editor, not "these walls don't exist").
 *  - Lights: `lights` layers on the floor that are VISIBLE (hiding a lights layer = lights off);
 *    a GM-only layer makes its lights GM-only (the player filter drops them).
 *  - Ambient: the floor's night filters (`floorAmbient`). */
import type { DoorSegment, WallSegment } from '../../../types/fog';
import type { FloorLight, FloorLighting } from '../../../types/lighting';
import { floorAmbient, layerFloor, type DoorItem, type LightItem, type WallItem } from '../document/battle';
import type { Layer, MapProjectDoc } from '../document/types';
import { scalePoints } from './sendMath';

export interface FloorBattleData {
  walls: WallSegment[];
  doors: DoorSegment[];
  lighting: FloorLighting;
  /** Auto-wall candidates nobody accepted yet (sent as walls; the send dialog shows the count). */
  unreviewedWalls: number;
}

function layersOnFloor(doc: Pick<MapProjectDoc, 'groups' | 'floors'>, floorId: string): Map<string, Layer> {
  const out = new Map<string, Layer>();
  for (const g of doc.groups) for (const l of g.layers) if (layerFloor(doc, l) === floorId) out.set(l.id, l);
  return out;
}

export const wallToSegment = (w: WallItem, s = 1): WallSegment => ({ id: w.id, points: scalePoints(w.points, s) });

export function doorToSegment(d: DoorItem, s = 1): DoorSegment {
  const seg: DoorSegment = { id: d.id, points: scalePoints(d.points, s), open: d.open === true };
  if (d.secret) seg.secret = true;
  return seg;
}

export function lightToFloorLight(l: LightItem, gmLayer: boolean, s = 1): FloorLight {
  const f: FloorLight = { id: l.id, x: l.x * s, y: l.y * s, bright: l.bright, dim: l.dim, colour: l.colour };
  if (l.intensity !== undefined && l.intensity < 1) f.intensity = l.intensity;
  if (l.flicker && l.flicker !== 'none') f.flicker = l.flicker;
  if (l.ignoreWalls) f.ignoreWalls = true;
  if (l.gmOnly || gmLayer) f.gmOnly = true;
  return f;
}

/** `exportScale` = sent image px / editor image px (1 for the default full-size send). */
export function floorBattleData(doc: Pick<MapProjectDoc, 'groups' | 'floors' | 'walls' | 'doors' | 'lights'>, floorId: string, exportScale = 1): FloorBattleData {
  const layers = layersOnFloor(doc, floorId);
  const isWalls = (id: string) => layers.get(id)?.kind === 'walls';
  const walls: WallSegment[] = [];
  let unreviewedWalls = 0;
  for (const w of doc.walls) {
    if (!isWalls(w.layer)) continue;
    walls.push(wallToSegment(w, exportScale));
    if (w.candidate) unreviewedWalls++;
  }
  const doors = doc.doors.filter((d) => isWalls(d.layer)).map((d) => doorToSegment(d, exportScale));
  const lights: FloorLight[] = [];
  for (const l of doc.lights) {
    const layer = layers.get(l.layer);
    if (!layer || layer.kind !== 'lights' || !layer.visible) continue;
    lights.push(lightToFloorLight(l, layer.gmOnly, exportScale));
  }
  const ambient = floorAmbient(doc, floorId);
  return { walls, doors, lighting: { ambient, lights }, unreviewedWalls };
}
