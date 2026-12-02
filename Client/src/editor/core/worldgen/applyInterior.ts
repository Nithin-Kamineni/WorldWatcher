/** Plan 12 S12: "Make battle map" from a building - the interior generator (city/interior.ts) on a
 * BATTLEMAP, as ONE undo step "Generate interior": the street round the building and each room's
 * floor (shapes on a "Floor" paths layer), walls and doors on a walls layer (so the map is ready for
 * fog and line of sight when sent to a campaign), lights on a lights layer, room names on a labels
 * layer. Ids are `ci<part><seed36>.<ref>`, so a re-run replaces only what it made. */
import type { Editor } from '../Editor';
import { editWallsAndDoors, squarePx } from '../battle/wallActions';
import { LIGHT_PRESETS, type DoorItem, type LightItem, type WallItem } from '../document/battle';
import { allLayers } from '../document/createDocument';
import type { LabelItem } from '../document/labels';
import type { Layer, LayerKind } from '../document/types';
import type { ShapeItem, VectorItem } from '../document/vector';
import { buildInterior } from './city/interior';
import { BUILDING_USES, type BuildingUse, type InteriorResult, type InteriorSettings } from './city/types';

export const INTERIOR_LABEL = 'Generate interior';

type InteriorLayerKey = 'floor' | 'walls' | 'lights' | 'rooms';
const LAYERS: Record<InteriorLayerKey, { kind: LayerKind; name: string }> = {
  floor: { kind: 'paths', name: 'Floor' },
  walls: { kind: 'walls', name: 'Walls' },
  lights: { kind: 'lights', name: 'Lights' },
  rooms: { kind: 'labels', name: 'Room names' },
};

const isInteriorId = (id: string): boolean => /^ci[fwdqLs][0-9a-z]+\./.test(id);

export interface InteriorOutcome {
  applied: boolean;
  message: string;
  rooms: number;
  doors: number;
}

const LIGHT_PRESET: Record<InteriorResult['lights'][number]['kind'], string> = { hearth: 'Torch', torch: 'Torch', lantern: 'Lantern', candle: 'Candle' };

function interiorLayer(editor: Editor, key: InteriorLayerKey): Layer | undefined {
  return allLayers(editor.doc).find((l) => l.kind === LAYERS[key].kind && l.params.worldgenInterior === key);
}

export function normalizeInteriorSettings(p: Partial<InteriorSettings>): InteriorSettings {
  const n = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const side = p.doorSide === 'n' || p.doorSide === 'e' || p.doorSide === 's' || p.doorSide === 'w' ? p.doorSide : 's';
  return {
    seed: Math.floor(n(p.seed, 1)) >>> 0,
    use: (BUILDING_USES as readonly string[]).includes(p.use as string) ? (p.use as BuildingUse) : 'house',
    widthSq: Math.max(4, Math.min(40, Math.round(n(p.widthSq, 10)))),
    heightSq: Math.max(4, Math.min(40, Math.round(n(p.heightSq, 8)))),
    doorSide: side,
    margin: Math.max(0, Math.min(6, Math.round(n(p.margin, 2)))),
    ...(typeof p.name === 'string' && p.name ? { name: p.name.slice(0, 80) } : {}),
  };
}

/** Lay out a building's interior on the open battlemap (one undo step). */
export async function generateInterior(editor: Editor, partial: Partial<InteriorSettings>): Promise<InteriorOutcome> {
  if (editor.doc.mode !== 'battlemap') {
    const message = 'Interiors are laid out on battle maps.';
    editor.notify(message, 'warning');
    return { applied: false, message, rooms: 0, doors: 0 };
  }
  const settings = normalizeInteriorSettings(partial);
  const r = buildInterior(settings);
  const sq = squarePx(editor);
  const P = (v: number) => Math.round(v * sq * 10) / 10;
  const tag = (settings.seed >>> 0).toString(36);
  const id = (part: string, ref: string) => `ci${part}${tag}.${ref}`;

  const own = !editor.history.grouping;
  if (own) editor.history.beginGroup({ label: INTERIOR_LABEL });
  const done = (async () => {
    try {
      const ids = new Map<InteriorLayerKey, string>();
      for (const key of Object.keys(LAYERS) as InteriorLayerKey[]) {
        let layer = interiorLayer(editor, key);
        if (!layer) {
          const lid = await editor.addLayer(LAYERS[key].kind, LAYERS[key].name, { worldgenInterior: key });
          layer = allLayers(editor.doc).find((l) => l.id === lid)!;
        }
        ids.set(key, layer.id);
      }
      const L = (k: InteriorLayerKey) => ids.get(k)!;

      const shapes: ShapeItem[] = [];
      // the street / yard round the building, then each room's floor
      shapes.push({ id: id('s', 'street'), layer: L('floor'), kind: 'rect', points: [], box: { cx: P(r.mapW / 2), cy: P(r.mapH / 2), rx: P(r.mapW / 2), ry: P(r.mapH / 2) }, fill: { material: 'cobble', colour: '#8a8378', opacity: 1 }, border: null, z: 0 });
      for (const room of r.rooms)
        shapes.push({ id: id('f', room.ref), layer: L('floor'), kind: 'rect', points: [], box: { cx: P(room.x + room.w / 2), cy: P(room.y + room.h / 2), rx: P(room.w / 2), ry: P(room.h / 2) }, fill: { material: room.floor, colour: '#6b6256', opacity: 1 }, border: null, z: 1 });
      const walls: WallItem[] = r.walls.filter((w) => w.length >= 4).map((w, i) => ({ id: id('w', `w${i}`), layer: L('walls'), points: w.map(P) }));
      const doors: DoorItem[] = r.doors.map((d, i) => ({ id: id('d', `d${i}`), layer: L('walls'), points: d.points.map(P), ...(d.secret ? { secret: true } : {}) }));
      const lights: LightItem[] = r.lights.map((l, i) => {
        const preset = LIGHT_PRESETS.find((p) => p.name === LIGHT_PRESET[l.kind]) ?? LIGHT_PRESETS[1];
        return { id: id('q', `q${i}`), layer: L('lights'), x: P(l.x), y: P(l.y), bright: l.kind === 'hearth' ? 10 : preset.bright, dim: l.kind === 'hearth' ? 30 : preset.dim, colour: l.kind === 'hearth' ? '#ff9a4a' : preset.colour, ...(preset.flicker || l.kind === 'hearth' ? { flicker: 'torch' as const } : {}) };
      });
      const labels: LabelItem[] = r.labels.map((l, i) => ({ id: id('L', `r${i}`), layer: L('rooms'), text: l.text, x: P(l.x), y: P(l.y), font: 'IM FELL DW Pica', size: Math.round(sq * 0.32 * 10) / 10, colour: '#2b2116', outline: { colour: '#f3ead2', width: Math.max(1, Math.round(sq * 0.03)), opacity: 0.85 } }) as LabelItem);

      const swap = <T extends VectorItem>(coll: 'shapes' | 'lights' | 'labels' | 'walls' | 'doors', items: T[]) => {
        const keep = new Set(items.map((it) => it.id));
        const remove = (editor.doc[coll] as readonly VectorItem[]).filter((it) => isInteriorId(it.id) && !keep.has(it.id)).map((it) => it.id);
        return { put: items, remove };
      };
      if (!(await editor.editVector('shapes', INTERIOR_LABEL, swap('shapes', shapes)))) throw new Error('Could not write the floors.');
      await editWallsAndDoors(editor, INTERIOR_LABEL, swap('walls', walls), swap('doors', doors));
      const lt = swap('lights', lights);
      if (lt.put.length || lt.remove.length) await editor.editVector('lights', INTERIOR_LABEL, lt);
      const lb = swap('labels', labels);
      if (lb.put.length || lb.remove.length) await editor.editVector('labels', INTERIOR_LABEL, lb);
    } finally {
      if (own) await editor.history.endGroup();
    }
  })();
  if (own) editor.track(done);
  await done;
  const message = `Laid out ${settings.name ? `${settings.name}: ` : ''}${r.rooms.length} room${r.rooms.length === 1 ? '' : 's'}, ${r.doors.length} door${r.doors.length === 1 ? '' : 's'}`;
  editor.notify(message, 'success');
  return { applied: true, message, rooms: r.rooms.length, doors: r.doors.length };
}
