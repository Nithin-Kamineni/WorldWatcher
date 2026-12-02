/** The map project document (Plan/05 §1.1): everything about a map except its raster bytes.
 *
 * Stored as `map_projects.document` (jsonb) and journaled/undone through the command bus. The
 * raster lives in sparse 512² tiles referenced from `raster.tiles` by content hash.
 *
 * Phase 1 defines the full shape so later phases only fill in arrays; collections whose item
 * types belong to a later phase (paths, regions, labels...) are typed as `unknown[]` until that
 * phase gives them a real type - `migrate()` keeps whatever is in them. */
import type { DoorItem, FloorSpec, LightItem, WallItem } from './battle';
import type { PlacedObject } from './objects';
import type { PathItem, RegionItem, ShapeItem } from './vector';
import type { LabelItem, LabelPreset } from './labels';
import type { OverlayItem } from './overlays';
import type { PinItem } from './pins';
import type { RiverItem } from './rivers';
import type { ParentLink } from './parentLink';
import type { FeatureNames } from './featureNames';
import type { WorldgenRecord } from '../worldgen/record';
import type { PeopleRecordV2 } from '../worldgen/people/societyRecord';
import type { MagicRecord } from '../worldgen/magic/record';
import type { CityRecord } from '../worldgen/city/record';
import type { ThemeExtras } from '../theme/themeExtras';

/** Bump when the shape changes, and teach `migrate()` the step (tested against fixtures). */
export const SCHEMA_VERSION = 1;

export type MapMode = 'atlas' | 'battlemap';
export type UnitName = 'mi' | 'km' | 'ft' | 'm';

export interface GridSpec {
  kind: 'none' | 'square' | 'hex';
  /** Image px per grid cell: a square's side; a hex's flat-to-flat width (Phase 6, core/overlay/grid.ts). */
  pxPerSquare: number;
  feetPerSquare: number;
  visible: boolean;
  colour: string;
  opacity: number;
  /** Phase 6. Hex only: 'flat' = flat top (WD "flat hex"), 'pointed' = pointy top. */
  hexOrientation: 'flat' | 'pointed';
  /** Image px. */
  lineWidth: number;
  /** Image px the whole grid is shifted by. */
  offsetX: number;
  offsetY: number;
  /** WD "Layer": drawn above the objects (true) or just under them, above paths/regions (false). */
  aboveObjects: boolean;
  /** Included in exports (decided 2026-11-29; the export dialog can override per export). */
  exported: boolean;
}

export interface CanvasSpec {
  /** Image px. 8192 is the default long side (R3); 16384 is experimental. */
  width: number;
  height: number;
  units: { name: UnitName; perPixel: number };
  grid: GridSpec;
  /** Plan/10 GLB3: 'equirect' = a 2:1 world map that wraps left-right and gets the Globe view
   * (core/globe/). Omitted = 'flat'. No schema bump. */
  projection?: 'flat' | 'equirect';
}

export type LayerGroupId = 'water' | 'terrain' | 'paths' | 'objects' | 'regions' | 'effects' | 'labels' | 'overlay';

/** Layer kinds. `land` is the atlas landmass (one per document, not deletable); the rest are
 * Plan/05's typed user layers. Phase 1 draws land and the two paint kinds; the others exist so
 * documents made by later phases load here unchanged. */
export type LayerKind =
  | 'land'
  /** The map-wide freshwater mask (Phase 3): one per document, id FRESHWATER_LAYER_ID, not
   * deletable (document/freshwater.ts `ensureFreshwaterLayer`). Lakes, rivers, the brush. */
  | 'freshwater'
  | 'texturePaint'
  | 'colourPaint'
  | 'stamps'
  | 'paths'
  | 'regions'
  | 'labels'
  /** Phase 7: a filter (night, mist, underwater, vignette, grade) with an R8 "removed here" mask
   * store = the layer id (document/battle.ts `filterParams`). */
  | 'filter'
  /** Phase 7: light sources (the `lights` vector collection). */
  | 'lights'
  /** Phase 7: walls and doors (the `walls` / `doors` vector collections), image px. Never part
   * of the rendered art. */
  | 'walls'
  /** Phase 6: boxes, frame, compass, rhumb lines, scale bar and trace images (document/overlays.ts). */
  | 'overlays'
  /** Phase 8: a pin GROUP (document/pins.ts). `params` = { colour, glyph }; `gmOnly` hides the
   * whole group from players; `visible` is the group's toggle. */
  | 'pins'
  /** Plan/10 GLB1: the blackout (document/unexplored.ts). One per map, fixed id
   * UNEXPLORED_LAYER_ID, R8 mask = layer id, 255 = unexplored. Atlas maps only. */
  | 'unexplored'
  /** AU5: the map-wide height layer (document/elevation.ts). One per atlas map, fixed id
   * ELEVATION_LAYER_ID, R8 at the land's scale; hill shading + contours, drawn on land only. */
  | 'elevation'
  /** Reserved by Plan/05; Phase 6 keeps grid in `canvas.grid` and the rest on `overlays` layers. */
  | 'grid'
  | 'frame'
  | 'trace';

/** Per-layer blend (Plan/03 §3). Drawn by the paint layers (EditorScene; maths in
 * editor/core/paint/colourBlend.ts). */
export const BLEND_MODES = ['normal', 'multiply', 'screen', 'overlay', 'softLight'] as const;
export type BlendMode = (typeof BLEND_MODES)[number];

export interface Layer {
  id: string;
  kind: LayerKind;
  name: string;
  visible: boolean;
  locked: boolean;
  /** 0..1 */
  opacity: number;
  blend: BlendMode;
  /** Hidden from players (atlas pins/regions, Plan Q4). */
  gmOnly: boolean;
  /** Kind-specific settings (a paint layer's colour, ...). Kept whole by migrate(). */
  params: Record<string, unknown>;
  /** Phase 7: the floor this layer belongs to (`doc.floors` id). Omitted = the first floor
   * (document/battle.ts `layerFloor`). */
  floor?: string;
}

export interface LayerGroup {
  id: LayerGroupId;
  /** Groups are fixed (Wonderdraft-style); their order is the draw order, bottom first. */
  layers: Layer[];
  collapsed: boolean;
}

/** Raster kinds whose content is sparse mask tiles. */
export const RASTER_KINDS: ReadonlySet<LayerKind> = new Set<LayerKind>(['land', 'freshwater', 'texturePaint', 'colourPaint', 'filter', 'unexplored', 'elevation']);
// Phase 7: a filter layer's R8 store is its "removed here" mask - created, saved, journaled and
// undone like any raster store, but never drawn as paint (EditorScene only makes paint views for
// land / colourPaint / texturePaint; editor/render/FilterRenderer.ts samples it).

/** One stored tile: which layer, which tile (engine/maskTiles `tileKey`), and the sha256 of its
 * deflated bytes (the server's content address). */
export interface TileRef {
  layer: string;
  key: number;
  hash: string;
}

export interface RasterSpec {
  tileSize: 512;
  /** Mask px per image px (0.5 = 1:2, Plan/04 §4.1). */
  scale: number;
  tiles: TileRef[];
}

export interface MapProjectDoc {
  schemaVersion: number;
  mode: MapMode;
  canvas: CanvasSpec;
  themeId: string;
  themeOverrides: Record<string, unknown>;
  /** Atlas: the sea. Battlemap: the bare floor under every layer. */
  background: { colour: string };
  groups: LayerGroup[];
  /** Stamps per `stamps` layer id (Phase 4, document/objects.ts): an unordered set keyed by
   * object id; edited ONLY through `Editor.writeObjects` deltas (journal + undo stay small). */
  objects: Record<string, PlacedObject[]>;
  /** Phase 5 (document/vector.ts): unordered sets keyed by id, each item naming its layer; edited
   * ONLY through `Editor.writeVector` deltas. Paths and shapes live on `paths` layers, territories
   * on `regions` layers. */
  paths: PathItem[];
  regions: RegionItem[];
  /** Phase 6 (document/labels.ts): MSDF map text, the `labels` vector collection (writeVector). */
  labels: LabelItem[];
  shapes: ShapeItem[];
  /** Phase 6 (document/overlays.ts): boxes, frame, compass, rhumb lines, scale bar, trace images -
   * the `overlays` vector collection (writeVector). */
  overlays: OverlayItem[];
  /** Phase 6: this map's own label presets (added / edited); the theme's come from
   * theme/labelPresets.ts. Edited with writeDoc (`['labelPresets']`). Omitted when empty. */
  labelPresets?: LabelPreset[];
  /** Phase 9 theme manager (theme/themeExtras.ts): palettes and the new-path colour a theme
   * apply set. Edited with writeDoc (`['themeExtras']`). Omitted = the theme's own. */
  themeExtras?: ThemeExtras;
  /** Phase 8 (document/pins.ts): atlas pins, the `pins` vector collection (writeVector), each on
   * a `pins` layer (= its group). They store links, never names. */
  pins: PinItem[];
  /** Plan/09 ART1 (core/assets/styles.ts): the map's art style ids - the asset browser shows these
   * first. Omitted = the mode's house style. Edited with writeDoc (`['artStyle']`). */
  artStyle?: string[];
  /** Plan/09 ART7 (core/assets/suggest.ts): what the map is, as map-library tags (`site:tavern`,
   * `env:forest`) - drives "Suggested for this map". Omitted when empty. writeDoc `['mapTags']`. */
  mapTags?: string[];
  /** Phase 7 (document/battle.ts): the `walls` / `doors` / `lights` vector collections
   * (writeVector). Walls and doors are the play map's shape and image-px space (types/fog.ts) plus
   * `layer`, so "send to map" is a copy (Plan/05 §5.1, battle/toMapFloor.ts). */
  walls: WallItem[];
  doors: DoorItem[];
  lights: LightItem[];
  /** Phase 7: the battlemap's floors (one project -> several map_floors). Omitted = one implicit
   * floor (`docFloors`). Edited with writeDoc (`['floors']`). */
  floors?: FloorSpec[];
  /** Plan/11 UI4 (document/rivers.ts, ED3a 5): what each laid river WAS - its course and settings -
   * so it can be selected and re-drawn. The water itself is still raster, in the freshwater mask.
   * NOT a vector collection; edited with writeDoc (`['rivers']`) inside the raster edit's history
   * group. Omitted when empty, so an older map is simply raster-only. */
  rivers?: RiverItem[];
  /** Plan 12 S2 (worldgen/record.ts): what the world engine made - settings, summary, plates,
   * volcanoes, ores, rock shares - so a stage can be regenerated and later stages can read it. The
   * cells themselves are rebuilt from the settings. writeDoc(['worldgen']) inside the generation's
   * history group. Omitted on maps the engine never ran on. */
  worldgen?: WorldgenRecord;
  raster: RasterSpec;
  /** A detail map (Phase 8, core/atlas/detailRect.ts): the parent project and the crop, in the
   * PARENT's image px. The breadcrumb walks `map_projects.parent_project_id`; this is for
   * re-pulling terrain and drawing the child's outline on the parent. */
  parent?: ParentLink;
  /** R9 (Plan 12 S5, document/featureNames.ts): one name per river / range / sea across every map
   * of the chain, by feature id. Omitted when empty. */
  featureNames?: FeatureNames;
  /** Plan 12 S6 (worldgen/people/record.ts): what the people stage made - settings and the facts
   * behind each generated town / kingdom / landmark, keyed by document ids. GM-only: the player
   * filter drops it whole. writeDoc(['people']); omitted on maps never settled. S7: version 2 (people/societyRecord.ts). */
  people?: PeopleRecordV2;
  /** Plan 12 S8 (worldgen/magic/record.ts): the Magic stage - ley nexuses, lines, zones and floating
   * islands with why each is there, keyed by document ids. GM-only (the player filter drops it).
   * writeDoc(['magic']); omitted on maps without magic. */
  magic?: MagicRecord;
  /** Plan 12 S12 (worldgen/city/record.ts): the city generator - what each building is for, its
   * district, the points of interest and why each is there, keyed by document ids. GM-only (the
   * player filter drops it). writeDoc(['city']); omitted on maps without a generated city. */
  city?: CityRecord;
  /** Phase 8: what an import could not map (Plan/05 §5.2b: "kept in `raw`, never silently
   * dropped") - e.g. `raw.wonderdraft = { report, unknown }`. Kept whole by migrate(). */
  raw?: Record<string, unknown>;
}

export const GROUP_ORDER: LayerGroupId[] = ['water', 'terrain', 'paths', 'objects', 'regions', 'effects', 'labels', 'overlay'];

export const GROUP_LABELS: Record<LayerGroupId, string> = {
  water: 'Water',
  terrain: 'Terrain',
  paths: 'Paths',
  objects: 'Objects',
  regions: 'Regions',
  effects: 'Effects',
  labels: 'Labels',
  overlay: 'Overlay',
};

/** Which group a new layer of each kind goes into. */
export const KIND_GROUP: Record<LayerKind, LayerGroupId> = {
  land: 'terrain',
  // Its own group (WD files freshwater under its water tools) - and nothing else patches the
  // water group, so a freshwater layer added outside history by ensureFreshwaterLayer can never
  // be clobbered by undoing an older 'groups.N.layers' patch.
  freshwater: 'water',
  texturePaint: 'terrain',
  colourPaint: 'terrain',
  stamps: 'objects',
  paths: 'paths',
  regions: 'regions',
  labels: 'labels',
  overlays: 'overlay',
  // Top of the stack: pins draw above everything (and are never part of the rendered art).
  pins: 'overlay',
  filter: 'effects',
  lights: 'effects',
  // Editor-only lines, like pins: on top, never in the art.
  walls: 'overlay',
  // Plan/10 GLB1: drawn in its own overlay slot above labels and overlays (covers them too).
  unexplored: 'overlay',
  // AU5: beside freshwater - nothing else patches the water group (see document/elevation.ts).
  elevation: 'water',
  grid: 'overlay',
  frame: 'overlay',
  trace: 'overlay',
};
