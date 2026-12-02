/** Plan 12 S12: the city / town generator's contract (background page section 10, "City and town").
 *
 * The generator is original and PURE: `buildCity(input, settings)` (city/build.ts) turns a site
 * (canvas size, metres per px, where the water is, the rivers, the roads that arrive) and the DM's
 * settings into plain geometry. The writer (worldgen/applyCity.ts) turns that into the editor's own
 * vectors - streets are paths, blocks and buildings are shapes, walls use the wall style, districts
 * are territories, names are labels and points of interest are tier 4-5 pins - so everything stays
 * editable afterwards. Same determinism rules as every procgen stage: integer hashes, no
 * Math.random / Date, polynomial-free maths kept to + - * / sqrt / floor / atan2 / sin / cos of
 * hashed values only where the golden pins it (city.test.ts). Coordinates are canvas IMAGE px. */
import type { PinTier } from '../../document/pins';

export const CITY_SIZES = ['hamlet', 'village', 'town', 'city', 'metropolis'] as const;
export type CitySize = (typeof CITY_SIZES)[number];

/** Where the settlement sits. 'plain' = nothing special (open ground). */
export const CITY_SITES = ['plain', 'river', 'coast', 'lake', 'crossroads', 'hilltop', 'cliffside'] as const;
export type CitySite = (typeof CITY_SITES)[number];

export const CITY_DEFENCES = ['none', 'palisade', 'walls', 'citadel'] as const;
export type CityDefences = (typeof CITY_DEFENCES)[number];

/** organic = old town (irregular cells), grid = planned, radial = rings and spokes round a keep,
 * terraced = long blocks stepping along the slope. */
export const CITY_LAYOUTS = ['organic', 'grid', 'radial', 'terraced'] as const;
export type CityLayout = (typeof CITY_LAYOUTS)[number];

/** District kinds. 'market' and 'residential' always exist (residential fills whatever is not
 * asked for); the others appear when listed in `CitySettings.districts` AND the site allows them
 * (docks need water). 'castle' comes from defences 'citadel' (or a radial layout's keep).
 * 'outside' = the farms and shacks outside the walls (or beyond the edge of an unwalled town). */
export const DISTRICT_KINDS = ['market', 'temple', 'noble', 'docks', 'craft', 'slums', 'residential', 'castle', 'outside'] as const;
export type DistrictKind = (typeof DISTRICT_KINDS)[number];
/** The optional districts the DM can tick (the rest are automatic). */
export const OPTIONAL_DISTRICTS = ['temple', 'noble', 'docks', 'craft', 'slums', 'outside'] as const satisfies readonly DistrictKind[];

/** Points of interest (tier 4-5 landmarks, background page section 8 "Tier 5 · Street level"). */
export const LANDMARK_KINDS = [
  'inn',
  'tavern',
  'shrine',
  'temple',
  'guildhall',
  'smithy',
  'fence',
  'thieves-den',
  'haunted-house',
  'alchemist',
  'bathhouse',
  'stables',
  'library',
  'barracks',
  'manor',
  'warehouse',
  'lighthouse',
  'graveyard',
] as const;
export type LandmarkKind = (typeof LANDMARK_KINDS)[number];

/** What a building is used for - also what its battle-map interior is laid out as. */
export const BUILDING_USES = ['house', 'shop', 'inn', 'temple', 'hall', 'warehouse', 'keep', 'tower', 'manor', 'farm', 'stall'] as const;
export type BuildingUse = (typeof BUILDING_USES)[number];

export interface CitySettings {
  seed: number;
  size: CitySize;
  site: CitySite;
  defences: CityDefences;
  /** Gates in the wall, 0 = automatic (one per arriving road, 2..6). */
  gates: number;
  layout: CityLayout;
  /** Which optional districts the DM wants (OPTIONAL_DISTRICTS). */
  districts: DistrictKind[];
  /** 0 sparse with gardens .. 1 packed. */
  density: number;
  /** How many points of interest: 0 none, 1 a few, 2 some, 3 many. */
  landmarks: number;
  /** The tier of the most important point of interest: 3 (known across the kingdom), 4 or 5. */
  topTier: 3 | 4 | 5;
  /** Name the districts, main streets and points of interest (labels). */
  labels: boolean;
  /** The settlement's own name ('' = generated). */
  name: string;
}

/** The site as the generator sees it. Built by the writer from the open map (land + freshwater
 * layers, doc.rivers, doc.parent.context) - or by a test. */
export interface CityInput {
  /** Canvas, image px. */
  width: number;
  height: number;
  /** Metres per image px (> 0). */
  mPerPx: number;
  /** Where the water is (sea, lake or river): row-major `w x h`, 1 = water, covering the whole
   * canvas (cell = width / w image px). null = no water anywhere. */
  water: { w: number; h: number; data: Uint8Array } | null;
  /** Bearing the coast faces (degrees clockwise from north, towards the sea), when there is one. */
  coastFacingDeg?: number;
  /** Rivers crossing the canvas: centre line (flat image px) and width (image px). */
  rivers: { points: number[]; width: number }[];
  /** Bearings (from the centre outwards) of the roads that arrive; [] = the generator picks. */
  roads: number[];
  /** Bearing of DOWNHILL (degrees), when the ground slopes - terraced layouts and cliffside sites
   * step along it. */
  downhillDeg?: number;
}

export interface CityDistrict {
  ref: string;
  kind: DistrictKind;
  name: string;
  /** One closed outline (the union of its wards), image px. */
  outline: number[];
  /** Label anchor (inside the district). */
  x: number;
  y: number;
}

export type StreetKind = 'main' | 'street' | 'lane';

export interface CityStreet {
  ref: string;
  kind: StreetKind;
  /** Polyline, image px, >= 2 points. */
  points: number[];
  /** Full width, image px. */
  width: number;
  /** Main streets (and some others when `labels`) are named. */
  name?: string;
}

export interface CityBuilding {
  ref: string;
  /** Convex polygon, image px, clockwise or not (>= 3 points). */
  points: number[];
  districtRef: string;
  use: BuildingUse;
  /** 1..4 */
  storeys: number;
}

export interface CityWallGate {
  x: number;
  y: number;
  /** Bearing of the road through it, outwards. */
  bearingDeg: number;
  name?: string;
}

export interface CityWall {
  kind: 'palisade' | 'stone';
  /** The whole loop (closed), image px. */
  loop: number[];
  /** The loop cut open at the gates and where it meets water: what is drawn. */
  segments: number[][];
  towers: { x: number; y: number }[];
  gates: CityWallGate[];
}

export interface CityPlaza {
  ref: string;
  kind: 'market' | 'square' | 'temple-yard' | 'castle-yard';
  points: number[];
  name?: string;
}

export interface CityLandmark {
  ref: string;
  kind: LandmarkKind;
  name: string;
  x: number;
  y: number;
  /** The building it is in. */
  buildingRef: string;
  districtRef: string;
  tier: PinTier;
  /** Why it is here, in plain words ("by the east gate, where travellers arrive"). */
  why: string;
}

export interface CityLabel {
  ref: string;
  kind: 'city' | 'district' | 'street' | 'landmark' | 'water';
  text: string;
  x: number;
  y: number;
  /** Radians, clockwise (street names follow their street). */
  rotation?: number;
}

export interface CityResult {
  settings: CitySettings;
  name: string;
  centre: { x: number; y: number };
  /** Rough radius of the built-up area, image px. */
  radius: number;
  districts: CityDistrict[];
  streets: CityStreet[];
  buildings: CityBuilding[];
  wall: CityWall | null;
  /** The citadel's own ring (closed) and its keep, when defences = 'citadel'. */
  citadel: { loop: number[]; keepRef: string } | null;
  plazas: CityPlaza[];
  /** Plank bridges where a street crosses a river (polygons). */
  bridges: { ref: string; points: number[] }[];
  /** Piers into the water from the docks (polygons). */
  docks: { ref: string; points: number[] }[];
  /** Fields and gardens outside the walls (polygons). */
  fields: { ref: string; points: number[] }[];
  landmarks: CityLandmark[];
  labels: CityLabel[];
  stats: { buildings: number; population: number; areaHa: number };
}

// ------------------------------------------------------------------------- interiors

/** A building's interior as a battle map (S12 "Zoom to battle map"). Pure:
 * `buildInterior(settings)` (city/interior.ts). Units are 5 ft SQUARES; the writer multiplies by
 * the battlemap's px per square. The building sits inside a margin of street. */
export interface InteriorSettings {
  seed: number;
  use: BuildingUse;
  /** Footprint in squares (>= 4 x 4). */
  widthSq: number;
  heightSq: number;
  /** The side the street (and the front door) is on. */
  doorSide: 'n' | 'e' | 's' | 'w';
  /** Squares of street round the building (default 2). */
  margin?: number;
  name?: string;
}

export interface InteriorRoom {
  ref: string;
  name: string;
  /** Squares, in MAP coordinates (margin included). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Floor material id ('planks' / 'flagstone' / 'cobble' / 'dirt'). */
  floor: string;
}

export interface InteriorResult {
  settings: InteriorSettings;
  /** Whole map in squares (footprint + 2 x margin). */
  mapW: number;
  mapH: number;
  /** The footprint, squares, map coordinates. */
  outline: { x: number; y: number; w: number; h: number };
  rooms: InteriorRoom[];
  /** Wall polylines in squares (outer walls and partitions, cut where the doors are). */
  walls: number[][];
  /** Each door: [x1, y1, x2, y2] squares, along a wall. */
  doors: { points: [number, number, number, number]; secret?: boolean; exterior?: boolean }[];
  lights: { x: number; y: number; kind: 'hearth' | 'torch' | 'lantern' | 'candle' }[];
  /** Room names (labels) at room centres. */
  labels: { text: string; x: number; y: number }[];
}
