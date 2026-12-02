/** Upgrade any stored document to the current schema (Plan/05 §1.2) - and survive junk.
 *
 * The same lesson as the Play stores (CLAUDE.md "Both Play stores must tolerate older
 * persisted records"): a document saved by an older build, or a hand-edited one, must open.
 * Every field is checked and defaulted; unknown keys inside `params` and later-phase arrays are
 * kept, so nothing a newer phase wrote is lost when an older path re-saves it. A document from
 * a NEWER schema than this build understands is refused rather than silently down-converted.
 *
 * Pure; `migrate.test.ts` runs it against stored fixtures. */
import { normalizeParentLink } from './parentLink';
import { normalizeFeatureNames } from './featureNames';
import { createDocument, defaultGrid } from './createDocument';
import { normalizeRivers } from './rivers';
import { normalizeWorldgen } from '../worldgen/record';
import { normalizePeopleRecord } from '../worldgen/people/record';
import { normalizeMagicRecord } from '../worldgen/magic/record';
import { normalizeCityRecord } from '../worldgen/city/record';
import { FRESHWATER_LAYER_ID } from './freshwater';
import { ELEVATION_LAYER_ID } from './elevation';
import { UNEXPLORED_LAYER_ID } from './unexplored';
import { normalizeThemeExtras } from '../theme/themeExtras';
import { normalizeObjects, type PlacedObject } from './objects';
import { normalizePaths, normalizeRegions, normalizeShapes } from './vector';
import { normalizeLabels, normalizePresets } from './labels';
import { normalizeOverlays } from './overlays';
import { normalizePins } from './pins';
import { normalizeDoors, normalizeFloors, normalizeLights, normalizeWalls } from './battle';
import { rasterOwner } from './rasterIds';
import {
  GROUP_ORDER,
  KIND_GROUP,
  SCHEMA_VERSION,
  type BlendMode,
  type GridSpec,
  type Layer,
  type LayerGroup,
  type LayerGroupId,
  type LayerKind,
  type MapMode,
  type MapProjectDoc,
  type TileRef,
  type UnitName,
} from './types';

export class DocumentVersionError extends Error {
  readonly found: number;
  constructor(found: number) {
    super(`This map was saved by a newer version of the editor (schema ${found}; this build reads up to ${SCHEMA_VERSION}).`);
    this.found = found;
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown, d: number, min = -Infinity, max = Infinity) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d;
const str = (v: unknown, d: string) => (typeof v === 'string' ? v : d);
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], d: T): T => (allowed.includes(v as T) ? (v as T) : d);

const KINDS: LayerKind[] = ['land', 'freshwater', 'texturePaint', 'colourPaint', 'stamps', 'paths', 'regions', 'labels', 'overlays', 'pins', 'filter', 'lights', 'walls', 'unexplored', 'elevation', 'grid', 'frame', 'trace'];
const BLENDS: BlendMode[] = ['normal', 'multiply', 'screen', 'overlay', 'softLight'];
const UNITS: UnitName[] = ['mi', 'km', 'ft', 'm'];

function migrateLayer(raw: unknown, seen: Set<string>): Layer | null {
  if (!isObj(raw)) return null;
  const kind = oneOf(raw.kind, KINDS, 'colourPaint');
  if (!KINDS.includes(raw.kind as LayerKind)) return null; // an unknown kind can't be drawn or edited
  let id = str(raw.id, '');
  if (kind === 'land') id = 'land';
  if (kind === 'freshwater') id = FRESHWATER_LAYER_ID; // one map-wide mask, fixed id
  if (kind === 'unexplored') id = UNEXPLORED_LAYER_ID; // Plan/10 GLB1: one blackout mask, fixed id
  if (kind === 'elevation') id = ELEVATION_LAYER_ID; // AU5: one height layer, fixed id
  if (!id || seen.has(id)) return null;
  seen.add(id);
  return {
    id,
    kind,
    name: str(raw.name, kind === 'land' ? 'Land' : 'Layer'),
    visible: bool(raw.visible, true),
    locked: bool(raw.locked, false),
    opacity: num(raw.opacity, 1, 0, 1),
    blend: oneOf(raw.blend, BLENDS, 'normal'),
    gmOnly: bool(raw.gmOnly, false),
    params: isObj(raw.params) ? raw.params : {},
    // Phase 7: kept as-is; a floor id that no longer exists reads as the first floor (layerFloor).
    ...(typeof raw.floor === 'string' && raw.floor ? { floor: raw.floor } : {}),
  };
}

function migrateGroups(raw: unknown, mode: MapMode): LayerGroup[] {
  const seen = new Set<string>();
  const byId = new Map<LayerGroupId, LayerGroup>(GROUP_ORDER.map((id) => [id, { id, layers: [], collapsed: false }]));
  for (const g of arr(raw)) {
    if (!isObj(g)) continue;
    const id = g.id as LayerGroupId;
    const group = byId.get(id);
    if (!group) continue;
    group.collapsed = bool(g.collapsed, false);
    for (const l of arr(g.layers)) {
      const layer = migrateLayer(l, seen);
      // A layer filed under the wrong group goes back where its kind belongs.
      if (layer) byId.get(KIND_GROUP[layer.kind] === id ? id : KIND_GROUP[layer.kind])!.layers.push(layer);
    }
  }
  // An atlas always has its landmass.
  if (mode === 'atlas' && !seen.has('land')) {
    byId.get('terrain')!.layers.unshift({ id: 'land', kind: 'land', name: 'Land', visible: true, locked: false, opacity: 1, blend: 'normal', gmOnly: false, params: {} });
  }
  return GROUP_ORDER.map((id) => byId.get(id)!);
}

function migrateGrid(raw: unknown, mode: MapMode): GridSpec {
  const d = defaultGrid(mode);
  if (!isObj(raw)) return d;
  return {
    kind: oneOf(raw.kind, ['none', 'square', 'hex'] as const, d.kind),
    pxPerSquare: num(raw.pxPerSquare, d.pxPerSquare, 8, 2048),
    feetPerSquare: num(raw.feetPerSquare, d.feetPerSquare, 0.1, 1000),
    visible: bool(raw.visible, d.visible),
    colour: str(raw.colour, d.colour),
    opacity: num(raw.opacity, d.opacity, 0, 1),
    hexOrientation: oneOf(raw.hexOrientation, ['flat', 'pointed'] as const, d.hexOrientation),
    lineWidth: num(raw.lineWidth, d.lineWidth, 0.25, 256),
    offsetX: num(raw.offsetX, d.offsetX, -1e5, 1e5),
    offsetY: num(raw.offsetY, d.offsetY, -1e5, 1e5),
    aboveObjects: bool(raw.aboveObjects, d.aboveObjects),
    exported: bool(raw.exported, d.exported),
  };
}

function migrateTiles(raw: unknown, layerIds: Set<string>): TileRef[] {
  const out: TileRef[] = [];
  const seen = new Set<string>();
  for (const t of arr(raw)) {
    if (!isObj(t)) continue;
    const layer = str(t.layer, '');
    const key = t.key;
    const hash = str(t.hash, '');
    // A texture layer's slot stores (`${id}~m3`, rasterIds.ts) belong to their layer.
    if (!layerIds.has(rasterOwner(layer)) || typeof key !== 'number' || !Number.isInteger(key) || key < 0 || !/^[0-9a-f]{64}$/.test(hash)) continue;
    const k = `${layer}:${key}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ layer, key, hash });
  }
  return out;
}

/** Returns a current-schema document. Throws DocumentVersionError for a newer schema. */
/** Plan/09 ART1 / ART7: the map's art style ids or map tags (distinct, non-empty strings);
 * undefined when there are none. */
function normalizeArtStyle(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const ids = [...new Set(raw.filter((s): s is string => typeof s === 'string' && s.length > 0 && s.length <= 64))];
  return ids.length ? ids : undefined;
}

export function migrate(raw: unknown): MapProjectDoc {
  const src: Obj = isObj(raw) ? raw : {};
  const version = num(src.schemaVersion, 0);
  if (version > SCHEMA_VERSION) throw new DocumentVersionError(version);

  const mode: MapMode = src.mode === 'battlemap' ? 'battlemap' : 'atlas';
  const canvasRaw = isObj(src.canvas) ? src.canvas : {};
  const base = createDocument({ mode, width: num(canvasRaw.width, 8192), height: num(canvasRaw.height, mode === 'atlas' ? 4096 : 8192) });
  const unitsRaw = isObj(canvasRaw.units) ? canvasRaw.units : {};

  // v0 -> v1: pre-release documents kept a flat `layers` array instead of groups.
  const groupsRaw = Array.isArray(src.groups)
    ? src.groups
    : Array.isArray(src.layers)
      ? GROUP_ORDER.map((id) => ({ id, layers: (src.layers as unknown[]).filter((l) => isObj(l) && KIND_GROUP[l.kind as LayerKind] === id) }))
      : base.groups;
  const groups = migrateGroups(groupsRaw, mode);
  const layerIds = new Set(groups.flatMap((g) => g.layers.map((l) => l.id)));
  const rasterRaw = isObj(src.raster) ? src.raster : {};

  // Phase 4 typed these (document/objects.ts); a bad entry is dropped, not the whole layer. Kept
  // for every key, even a layer id that no longer exists - harmless, and a later undo may need it.
  const objects: Record<string, PlacedObject[]> = {};
  if (isObj(src.objects)) for (const [k, v] of Object.entries(src.objects)) if (Array.isArray(v)) objects[k] = normalizeObjects(v);

  return {
    ...base,
    schemaVersion: SCHEMA_VERSION,
    canvas: {
      width: base.canvas.width,
      height: base.canvas.height,
      units: { name: oneOf(unitsRaw.name, UNITS, base.canvas.units.name), perPixel: num(unitsRaw.perPixel, base.canvas.units.perPixel, 1e-6, 1e6) },
      grid: migrateGrid(canvasRaw.grid, mode),
      // Plan/10 GLB3: omitted = flat.
      ...(canvasRaw.projection === 'equirect' ? { projection: 'equirect' as const } : {}),
    },
    themeId: str(src.themeId, base.themeId),
    themeOverrides: isObj(src.themeOverrides) ? src.themeOverrides : {},
    background: { colour: str(isObj(src.background) ? src.background.colour : undefined, base.background.colour) },
    groups,
    objects,
    // Phase 5 (document/vector.ts): bad entries dropped, the rest kept (even on a missing layer).
    paths: normalizePaths(src.paths),
    regions: normalizeRegions(src.regions),
    // Phase 6 (document/labels.ts, document/overlays.ts): same rule as the vector items.
    labels: normalizeLabels(src.labels),
    shapes: normalizeShapes(src.shapes),
    overlays: normalizeOverlays(src.overlays),
    ...(normalizePresets(src.labelPresets).length ? { labelPresets: normalizePresets(src.labelPresets) } : {}),
    ...(normalizeThemeExtras(src.themeExtras) ? { themeExtras: normalizeThemeExtras(src.themeExtras) } : {}),
    // Phase 8 (document/pins.ts): same rule as the vector items; a bad link leaves the pin unlinked.
    pins: normalizePins(src.pins),
    ...(normalizeArtStyle(src.artStyle) ? { artStyle: normalizeArtStyle(src.artStyle) } : {}),
    ...(normalizeArtStyle(src.mapTags) ? { mapTags: normalizeArtStyle(src.mapTags) } : {}),
    ...(isObj(src.raw) ? { raw: src.raw } : {}),
    // Phase 7 (document/battle.ts): same rule as the vector items.
    walls: normalizeWalls(src.walls),
    doors: normalizeDoors(src.doors),
    lights: normalizeLights(src.lights),
    ...(normalizeFloors(src.floors).length ? { floors: normalizeFloors(src.floors) } : {}),
    // Plan/11 UI4 (document/rivers.ts): an older map has no `rivers`, so its water stays
    // raster-only - it is still there, it just cannot be re-drawn.
    ...(normalizeRivers(src.rivers).length ? { rivers: normalizeRivers(src.rivers) } : {}),
    // Plan 12 S2: the world engine's record (worldgen/record.ts), when it ran on this map.
    ...(normalizeWorldgen(src.worldgen) ? { worldgen: normalizeWorldgen(src.worldgen)! } : {}),
    raster: { tileSize: 512, scale: num(rasterRaw.scale, 0.5, 0.125, 1), tiles: migrateTiles(rasterRaw.tiles, layerIds) },
    // Plan 12 S5 (document/parentLink.ts): frame, mode, context and the sync base ride along.
    ...(normalizeParentLink(src.parent) ? { parent: normalizeParentLink(src.parent)! } : {}),
    ...(normalizeFeatureNames(src.featureNames) ? { featureNames: normalizeFeatureNames(src.featureNames)! } : {}),
    // Plan 12 S6: the people stage's record (worldgen/people/record.ts), when it ran on this map.
    ...(normalizePeopleRecord(src.people) ? { people: normalizePeopleRecord(src.people)! } : {}),
    // Plan 12 S8: the Magic stage's record (worldgen/magic/record.ts).
    ...(normalizeMagicRecord(src.magic) ? { magic: normalizeMagicRecord(src.magic)! } : {}),
    // Plan 12 S12: the city generator's record (worldgen/city/record.ts).
    ...(normalizeCityRecord(src.city) ? { city: normalizeCityRecord(src.city)! } : {}),
  };
}
