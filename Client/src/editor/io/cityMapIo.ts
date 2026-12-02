/** Plan 12 S12: "Make city map" from a settlement pin and "Make battle map" from a building.
 *
 * Both make ANOTHER project and queue the generator to run when it opens (docOps
 * `requestCreationRecipe` - the New map screen's mechanism, so it is one undo step on the new map and
 * the same automation command the palette and the bridge run):
 *   - a city map is a From-context child of the open map at the pin (S5 `createDetailMap`, kind
 *     city / town, true km), then `city.generate` with settings read off the settlement (size from
 *     its population, site from why it is there, walls from its rank);
 *   - a battle map is a new battlemap the size of the building (5 ft squares from the city's metres
 *     per px), then `interior.generate` with the building's use and the side its street is on. The
 *     point-of-interest pin (if any) is linked to the new map.
 * Neither navigates - the caller opens the project. */
import type { Editor } from '../core/Editor';
import { frameBounds, isGlobe, makeGlobeFrame, unitsKmPerPx } from '../core/atlas/geoFrame';
import { clampRect } from '../core/atlas/detailRect';
import { rung, type RungId } from '../core/atlas/scaleLadder';
import { hash3 } from '../core/atlas/childDetail';
import type { PinItem } from '../core/document/pins';
import { cityBuildingInfo, cityFactsForPin, cityRecordOf, orientedBox } from '../core/worldgen/applyCity';
import { peopleRecordOf } from '../core/worldgen/applyPeople';
import { sizeForPopulation } from '../core/worldgen/city/settings';
import type { CityDefences, CitySettings, CitySite, CitySize, DistrictKind } from '../core/worldgen/city/types';
import type { SettlementTier, SiteReason } from '../core/worldgen/people/types';
import type { EditorScene } from '../render/EditorScene';
import { useMapProjectStore } from '../../store/useMapProjectStore';
import { createDetailMap } from './detailMapIo';
import { requestCreationRecipe } from './docOps';

export interface CityMapProgress {
  progress: number;
  message: string;
}

/** The plan for a city map of a pin (pure apart from reading the editor). */
export interface CityMapRequest {
  name: string;
  kind: Extract<RungId, 'city' | 'town'>;
  widthKm: number;
  heightKm: number;
  settings: Omit<CitySettings, 'seed'> & { seed: number };
}

/** km across (long edge) of the map a settlement of each size gets. */
const MAP_KM: Record<CitySize, number> = { hamlet: 0.5, village: 0.9, town: 1.6, city: 4, metropolis: 8 };
const ASPECT = 1.5;

function seedOf(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (hash3(h | 0, 12, 0x5c17) >>> 0) & 0x7fffffff;
}

const SITE_FROM_REASON: Partial<Record<SiteReason, CitySite>> = { harbour: 'coast', 'river-mouth': 'coast', confluence: 'river', ford: 'river', crossroads: 'crossroads', pass: 'hilltop', hill: 'hilltop', lake: 'lake', mine: 'hilltop', holy: 'plain', oasis: 'plain', farmland: 'plain' };

/** What a city map of this pin would be, or null when the pin is not a settlement. */
export function cityRequestForPin(editor: Editor, pinId: string): CityMapRequest | null {
  if (editor.doc.mode !== 'atlas' || editor.doc.city) return null;
  const pin = editor.doc.pins.find((p) => p.id === pinId);
  if (!pin) return null;
  const s = peopleRecordOf(editor)?.settlements.find((e) => e.pinId === pinId);
  if (!s && pin.glyph !== 'city' && pin.glyph !== 'town' && pin.glyph !== 'castle' && pin.glyph !== 'port') return null;
  const tier: SettlementTier = s?.tier ?? (pin.glyph === 'city' ? 'city' : 'town');
  const size: CitySize = s && s.population > 0 ? sizeForPopulation(s.population) : tier === 'capital' ? 'city' : tier === 'city' ? 'city' : tier === 'town' ? 'town' : 'village';
  const site: CitySite = s ? (SITE_FROM_REASON[s.reason] ?? (s.port ? 'coast' : 'plain')) : pin.glyph === 'port' ? 'coast' : 'plain';
  const defences: CityDefences = tier === 'capital' ? 'citadel' : size === 'city' || size === 'metropolis' ? 'walls' : size === 'town' ? (s && s.population > 3000 ? 'walls' : 'palisade') : size === 'village' ? 'palisade' : 'none';
  const big = size === 'city' || size === 'metropolis';
  const districts: DistrictKind[] = big ? ['temple', 'noble', 'craft', 'slums', 'outside', ...(s?.port || site === 'coast' || site === 'river' ? (['docks'] as DistrictKind[]) : [])] : size === 'town' ? ['temple', 'craft', 'slums', 'outside', ...(s?.port || site === 'coast' ? (['docks'] as DistrictKind[]) : [])] : ['temple', 'outside'];
  const widthKm = MAP_KM[size];
  return {
    name: s?.name ?? '',
    kind: big ? 'city' : 'town',
    widthKm,
    heightKm: Math.round((widthKm / ASPECT) * 1000) / 1000,
    settings: {
      seed: seedOf(`${editor.projectId}:${pinId}`),
      size,
      site,
      defences,
      gates: 0,
      layout: tier === 'capital' && size !== 'metropolis' ? 'radial' : 'organic',
      districts,
      density: big ? 0.75 : size === 'town' ? 0.6 : 0.35,
      landmarks: big ? 3 : size === 'hamlet' ? 1 : 2,
      topTier: tier === 'capital' || tier === 'city' ? 3 : 4,
      labels: true,
      name: s?.name ?? '',
    },
  };
}

/** Is this pin a settlement a city map can be made of? */
export function canMakeCityMap(editor: Editor, pinId: string): boolean {
  return cityRequestForPin(editor, pinId) !== null;
}

/** Make a From-context child map at the pin, sized for the settlement, and queue "Generate city"
 * to run when it opens. Resolves the new project id. Does not navigate. */
export async function makeCityMap(editor: Editor, scene: EditorScene, ctx: { worldId: string; campaignId: string | null }, pinId: string, onProgress: (p: CityMapProgress) => void = () => undefined): Promise<{ projectId: string; worldId: string }> {
  const req = cityRequestForPin(editor, pinId);
  const pin = editor.doc.pins.find((p) => p.id === pinId) as PinItem | undefined;
  if (!req || !pin) throw new Error('That pin is not a settlement.');
  const canvas = editor.doc.canvas;
  const longPx = rung(req.kind).longEdgePx;
  const size = { width: longPx, height: Math.max(64, Math.round(longPx / ASPECT)) };
  const name = req.name ? `${req.name}` : `${editor.name} city`;
  const progress = (p: { progress: number; message: string }) => onProgress({ progress: p.progress, message: p.message });
  let res: { projectId: string };
  let mPerPx: number | undefined;
  if (isGlobe(canvas)) {
    const frame = makeGlobeFrame(canvas, { x: pin.x, y: pin.y }, req.widthKm, req.heightKm, size);
    res = await createDetailMap(editor, scene, ctx, { rect: frameBounds(frame), frame, mode: 'context', kind: req.kind, name, resolution: '8k' }, progress);
  } else {
    // A flat map: the crop is a dot (the 64 px minimum), so the child's units would be the crop's -
    // the true scale rides on the recipe instead (`city.generate` mPerPx sets the units).
    const k = unitsKmPerPx(canvas);
    const w = k ? req.widthKm / k : 64;
    const h = k ? req.heightKm / k : 43;
    const rect = clampRect({ x: pin.x - w / 2, y: pin.y - h / 2, width: w, height: h }, canvas);
    res = await createDetailMap(editor, scene, ctx, { rect, mode: 'context', kind: req.kind, name, resolution: '8k' }, progress);
    const row = useMapProjectStore.getState().projects.find((p) => p.id === res.projectId);
    const childW = row?.width ?? size.width;
    mPerPx = (req.widthKm * 1000) / childW;
  }
  requestCreationRecipe(res.projectId, {
    label: 'Generate city',
    commands: [{ name: 'city.generate', args: { ...req.settings, ...(mPerPx ? { mPerPx: Math.round(mPerPx * 10000) / 10000 } : {}) } }],
    done: `Built ${req.name || 'the city'}`,
  });
  // The settlement pin now links to its city map.
  if (!pin.link) {
    const blocked = editor.vectorEditBlocker('pins', pin.layer);
    if (!blocked) await editor.editVector('pins', 'Link city map', { put: [{ ...pin, link: { type: 'project', id: res.projectId } }], remove: [] });
  }
  return { projectId: res.projectId, worldId: ctx.worldId };
}

const FT_PER_M = 3.2808;

/** Make a battlemap of a generated building's interior, queued to generate when it opens.
 * `target` is a building shape id or a point-of-interest pin id. Does not navigate. */
export async function makeBuildingBattleMap(editor: Editor, ctx: { worldId: string; campaignId: string | null }, target: string): Promise<{ projectId: string; worldId: string }> {
  const facts = cityFactsForPin(editor, target);
  const shapeId = facts?.shapeId ?? target;
  const info = cityBuildingInfo(editor, shapeId);
  const shape = editor.doc.shapes.find((s) => s.id === shapeId);
  const rec = cityRecordOf(editor);
  if (!info || !shape || !rec) throw new Error('That is not a generated building.');
  const widthSq = Math.max(4, Math.min(40, Math.round((info.widthM * FT_PER_M) / 5)));
  const heightSq = Math.max(4, Math.min(40, Math.round((info.heightM * FT_PER_M) / 5)));
  const doorSide = streetSide(editor, shape.points);
  const margin = 2;
  const pxPerSquare = 140;
  const name = info.landmark?.name ?? `${info.useLabel}, ${info.district}`;
  const row = await useMapProjectStore.getState().create({
    worldId: ctx.worldId,
    campaignId: ctx.campaignId,
    name: `${name} (interior)`,
    mode: 'battlemap',
    width: (widthSq + margin * 2) * pxPerSquare,
    height: (heightSq + margin * 2) * pxPerSquare,
    pxPerSquare,
    feetPerSquare: 5,
  });
  requestCreationRecipe(row.id, {
    label: 'Generate interior',
    commands: [{ name: 'interior.generate', args: { use: info.use, widthSq, heightSq, doorSide, margin, seed: seedOf(shapeId), name } }],
    done: `Laid out ${name}`,
  });
  const pinId = info.landmark?.pinId;
  const pin = pinId ? editor.doc.pins.find((p) => p.id === pinId) : undefined;
  if (pin && !pin.link && !editor.vectorEditBlocker('pins', pin.layer)) await editor.editVector('pins', 'Link battle map', { put: [{ ...pin, link: { type: 'project', id: row.id } }], remove: [] });
  return { projectId: row.id, worldId: ctx.worldId };
}

/** The side of a building (in its own frame: long side = width = x) its nearest street is on. */
function streetSide(editor: Editor, points: readonly number[]): 'n' | 'e' | 's' | 'w' {
  const box = orientedBox(points);
  let best = Infinity;
  let bx = 0;
  let by = 1;
  for (const p of editor.doc.paths) {
    if (!p.id.startsWith('cts')) continue;
    const pts = p.points;
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const ax = pts[i];
      const ay = pts[i + 1];
      const dx = pts[i + 2] - ax;
      const dy = pts[i + 3] - ay;
      const L2 = dx * dx + dy * dy || 1;
      let t = ((box.cx - ax) * dx + (box.cy - ay) * dy) / L2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax + dx * t - box.cx;
      const ey = ay + dy * t - box.cy;
      const d = ex * ex + ey * ey;
      if (d < best) {
        best = d;
        bx = ex;
        by = ey;
      }
    }
  }
  const c = Math.cos(box.angle);
  const s = Math.sin(box.angle);
  const u = bx * c + by * s;
  const v = -bx * s + by * c;
  return Math.abs(u) / Math.max(1e-6, box.long) > Math.abs(v) / Math.max(1e-6, box.short) ? (u > 0 ? 'e' : 'w') : v > 0 ? 's' : 'n';
}
