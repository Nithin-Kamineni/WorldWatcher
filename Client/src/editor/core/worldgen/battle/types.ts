/** Plan 12 S13: the battle-style generators' contract (dungeon, cave, wilderness, building, ship).
 *
 * Every generator is PURE and seeded (integer hashes only - `hash3` from atlas/childDetail.ts, no
 * Math.random / Date / sin / cos / pow / atan2 / hypot; polynomial trig from props/math.ts if
 * needed), one golden per generator. It returns a `BattleLayout` in **5 ft squares** (0,0 = the
 * map's top-left corner); `applyBattle.ts` turns that into the editor's own items on a BATTLEMAP
 * (shapes, paths, walls, doors, lights, labels, objects) as ONE undo step, so a generated map is
 * ready for fog and line of sight the moment it is sent to a campaign. */
import type { PathStyle } from '../../document/vector';
import type { BuildingUse } from '../city/types';

export const BATTLE_GEN_KINDS = ['dungeon', 'cave', 'wilderness', 'building', 'ship'] as const;
export type BattleGenKind = (typeof BATTLE_GEN_KINDS)[number];

// ------------------------------------------------------------------------------ settings

export const DUNGEON_STYLES = ['stone', 'crypt', 'ruin', 'mine'] as const;
export type DungeonStyle = (typeof DUNGEON_STYLES)[number];
export const ROOM_SIZES = ['small', 'medium', 'large'] as const;
export type RoomSize = (typeof ROOM_SIZES)[number];
export const CORRIDOR_STYLES = ['straight', 'bent', 'winding'] as const;
export type CorridorStyle = (typeof CORRIDOR_STYLES)[number];

export interface DungeonSettings {
  seed: number;
  /** Map size in squares (the canvas). */
  widthSq: number;
  heightSq: number;
  /** Rooms wanted, 2..40 (fewer when they don't fit). */
  rooms: number;
  roomSize: RoomSize;
  corridors: CorridorStyle;
  /** 0..1 extra corridors beyond the spanning tree (0 = a tree, 1 = many loops). */
  loops: number;
  /** 0..1 share of doors that are secret. */
  secretDoors: number;
  /** 0 none .. 3 many traps. */
  traps: number;
  /** 0..1 share of rooms with lights (torches / braziers). */
  lit: number;
  style: DungeonStyle;
}

export interface CaveSettings {
  seed: number;
  widthSq: number;
  heightSq: number;
  /** 0 tight tunnels .. 1 wide open caverns. */
  openness: number;
  /** 0 smooth round chambers .. 1 twisty, ragged walls. */
  twistiness: number;
  /** 0..1 underground pools and streams. */
  water: number;
  /** 0..3 raised ledges / height levels. */
  levels: number;
  /** 0..1 glowing fungus (lights) and mushroom clumps. */
  fungus: number;
  /** An opening at the map edge. */
  entrance: boolean;
}

export const WILDERNESS_SCENES = ['clearing', 'road', 'river-crossing', 'ruin', 'camp'] as const;
export type WildernessScene = (typeof WILDERNESS_SCENES)[number];
export const WILDERNESS_BIOMES = ['temperate', 'conifer', 'jungle', 'desert', 'swamp', 'snow'] as const;
export type WildernessBiome = (typeof WILDERNESS_BIOMES)[number];

export interface WildernessSettings {
  seed: number;
  widthSq: number;
  heightSq: number;
  scene: WildernessScene;
  biome: WildernessBiome;
  /** 0..1 tree / plant cover. */
  trees: number;
  /** 0..1 boulders and rock outcrops. */
  rocks: number;
}

export interface BuildingSettings {
  seed: number;
  use: BuildingUse;
  /** Footprint, squares (4..40). */
  widthSq: number;
  heightSq: number;
  /** Storeys above ground, 1..4 - one battlemap FLOOR each. */
  storeys: number;
  /** A cellar floor below. */
  cellar: boolean;
  doorSide: 'n' | 'e' | 's' | 'w';
  /** Squares of street / yard round the footprint (0..6). */
  margin: number;
}

export const SHIP_VESSELS = ['rowboat', 'keelboat', 'longship', 'sloop', 'brig', 'galleon', 'airship'] as const;
export type ShipVessel = (typeof SHIP_VESSELS)[number];
export const SHIP_SURROUNDS = ['sea', 'dock', 'sky'] as const;
export type ShipSurround = (typeof SHIP_SURROUNDS)[number];

export interface ShipSettings {
  seed: number;
  vessel: ShipVessel;
  /** Decks below the main deck (0..3, capped by the vessel). One battlemap FLOOR each. */
  decks: number;
  /** What is round the hull: open sea, a quay, or sky (airships). */
  surround: ShipSurround;
}

export interface BattleSettingsMap {
  dungeon: DungeonSettings;
  cave: CaveSettings;
  wilderness: WildernessSettings;
  building: BuildingSettings;
  ship: ShipSettings;
}
export type AnyBattleSettings = BattleSettingsMap[BattleGenKind];

// ------------------------------------------------------------------------------ result

/** A floor fill / feature area, in squares. rect + ellipse use x, y (top-left), w, h; polygon
 * uses `points` (flat [x0, y0, x1, y1, ...]). Drawn in array order, then by z. */
export interface BattleArea {
  ref: string;
  name?: string;
  shape: 'rect' | 'ellipse' | 'polygon';
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  points?: number[];
  /** A generated material id (paint/materials.ts GENERATED_MATERIAL_IDS) or null = flat colour. */
  material: string | null;
  colour: string;
  opacity?: number;
  z?: number;
  /** An outline drawn round it (width in squares). */
  border?: { style: PathStyle; colour: string; widthSq: number };
}

/** A line feature (road, stream, railing, rope bridge), squares. */
export interface BattlePath {
  points: number[];
  style: PathStyle;
  widthSq: number;
  colour: string;
  closed?: boolean;
  sharp?: boolean;
  /** Draw above the props. */
  overObjects?: boolean;
}

export interface BattleDoor {
  /** [x1, y1, x2, y2] squares - one opening, normally one square wide on a grid line. */
  points: [number, number, number, number];
  secret?: boolean;
  open?: boolean;
}

export const BATTLE_LIGHT_KINDS = ['torch', 'lantern', 'candle', 'hearth', 'brazier', 'campfire', 'fungus', 'magic'] as const;
export type BattleLightKind = (typeof BATTLE_LIGHT_KINDS)[number];

export interface BattleLight {
  x: number;
  y: number;
  kind: BattleLightKind;
}

export interface BattleLabel {
  text: string;
  x: number;
  y: number;
  /** room = a room / area name, small = a number or short note. */
  size?: 'room' | 'small';
}

/** A procedural prop (props/index.ts PROP_DEFS id + one of its seeds), centred at x, y; `sizeSq` =
 * how many squares across it should cover. */
export interface BattleProp {
  prop: string;
  seed: number;
  x: number;
  y: number;
  sizeSq: number;
  /** Degrees clockwise. */
  rot?: number;
}

export const BATTLE_NOTE_KINDS = ['trap', 'secret', 'treasure', 'hazard', 'stairs', 'entrance', 'feature'] as const;
export type BattleNoteKind = (typeof BATTLE_NOTE_KINDS)[number];

/** A GM-only marker (written on a GM-only labels layer "GM notes"). */
export interface BattleNote {
  kind: BattleNoteKind;
  x: number;
  y: number;
  text: string;
}

export interface BattleFloorPlan {
  /** 'f1' is the first (ground / main deck); more floors for storeys, cellars and decks. */
  id: string;
  name: string;
  areas: BattleArea[];
  paths: BattlePath[];
  /** Polylines, squares. A closed loop repeats its first point at the end. */
  walls: number[][];
  doors: BattleDoor[];
  lights: BattleLight[];
  labels: BattleLabel[];
  props: BattleProp[];
  notes: BattleNote[];
}

export interface BattleLayout {
  kind: BattleGenKind;
  settings: AnyBattleSettings;
  /** Map size, squares. */
  mapW: number;
  mapH: number;
  /** Under everything on every floor (null = none). */
  ground: { material: string | null; colour: string } | null;
  floors: BattleFloorPlan[];
  /** One line for the toast: "12 rooms, 14 doors (2 secret), 3 traps". */
  summary: string;
}

export const emptyFloor = (id: string, name: string): BattleFloorPlan => ({ id, name, areas: [], paths: [], walls: [], doors: [], lights: [], labels: [], props: [], notes: [] });
