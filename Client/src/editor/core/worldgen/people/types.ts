/** Plan 12 S6 (NM7): People and kingdoms - the CONTRACT between the pure engine (this folder) and
 * the editor side (applyPeople.ts, automation, UI).
 *
 * The people stage runs on ANY map with land, not only engine worlds ("kingdoms without touching
 * land"): `PeopleInput` is a coarse grid (<= 512 wide) built from the world's climate fields when the
 * map has them, else from the land / elevation / freshwater layers (peopleInput.ts). Everything after
 * that is a pure, seeded function of (input, settings) - integer hashes only, golden-tested like the
 * other stages - so re-running a single generator (kingdoms only, roads only) reproduces the rest.
 *
 * Coordinates in the RESULT are image px of the editor's canvas (`input.canvas`), so the editor writes
 * them straight into pins / paths / territories / labels. Grid cell (gx, gy) covers image px
 * [gx * canvas.width / w, (gx + 1) * canvas.width / w) - its centre is at (gx + 0.5) * sx. */
import type { WorldProjection } from '../settings';
import type { SocietyResult } from './societyTypes';

// ------------------------------------------------------------------------------ settings

export type LandmarkKind = 'lair' | 'mine' | 'ruins' | 'grove' | 'lighthouse' | 'battlefield' | 'holy' | 'portal' | 'camp' | 'tower';
export const LANDMARK_KINDS: readonly LandmarkKind[] = ['lair', 'mine', 'ruins', 'grove', 'lighthouse', 'battlefield', 'holy', 'portal', 'camp', 'tower'];

/** 1 legendary (world) .. 5 street level (city). Plan 12 section 8. */
export type LandmarkTier = 1 | 2 | 3 | 4 | 5;

export interface PeopleSettings {
  seed: number;
  /** Kingdoms; 0 = none. Auto (null) = from the land area and the map's scale. */
  kingdoms: number | null;
  /** Provinces per kingdom (average); 0 = none. */
  provinces: number;
  /** Borders prefer ridges / rivers (growth is slow across them). Both on by default; the sea and
   * deserts always slow growth. */
  followRidges: boolean;
  followRivers: boolean;
  /** 0..2 multiplier on the settlement hierarchy (1 = a few cities, more towns, villages a day apart). */
  settlements: number;
  /** Cultures = languages, 1..6 (F15: few languages per world). */
  cultures: number;
  /** Roads between settlements (R3 / least cost). */
  roads: boolean;
  /** Sea lanes between ports (RR28). */
  seaLanes: boolean;
  /** Castles / tolls / watchtowers at chokepoints (RR23). */
  strongholds: boolean;
  /** Landmarks per 1,000,000 km² of land (per 10% of the land when the map has no km); 0 = none. */
  landmarks: number;
  /** Finest landmark tier generated ("show from tier"): world 1, continent 2, kingdom 3, province 4. */
  landmarkTier: LandmarkTier;
  /** Landmark kinds generated (all by default). */
  landmarkKinds: LandmarkKind[];
  /** Name labels for kingdoms / provinces / settlements, placed for you (R1, R2). */
  labels: boolean;
  /** Kingdoms create "generated" factions (the user's call). The editor side does the API work. */
  factions: boolean;
  // ---- S7 (NM8): society. Appended last: `peopleFingerprint` strips these five keys, so S6's
  // golden does not move.
  /** Religions, 0..6 (also <= the number of settlements); 0 = none. */
  religions: number;
  /** Trade routes between settlements (F11). */
  trade: boolean;
  /** Monster lairs: density multiplier 0..3 (1 = about one per 300,000 km² of fitting land); 0 = none. */
  lairs: number;
  /** Ruins: 0..3 multiplier (1 = about one per eight settlements); 0 = none. */
  ruins: number;
  /** Coats of arms for kingdoms and cities. The engine ignores it; the editor draws them. */
  heraldry: boolean;
}

// ------------------------------------------------------------------------------ input

export interface PeopleInput {
  w: number;
  h: number;
  /** Editor canvas the result's image px are on. */
  canvas: { width: number; height: number };
  projection: WorldProjection;
  /** Globe maps wrap east-west. */
  wrapX: boolean;
  /** km per CANVAS px (the map's units, else a nominal Earth-size world on globes, else null). */
  kmPerPx: number | null;
  /** Latitude per row, degrees (flat maps without a world: a nominal 50..30). */
  lat: Float32Array;
  /** 1 land, 0 sea, 2 lake. */
  land: Uint8Array;
  /** Metres above the sea (0 on sea). */
  elevM: Int16Array;
  /** River size per cell: 0 none, 1..255 (grows with flow / order; freshwater mask + doc.rivers). */
  river: Uint8Array;
  /** BIOME_IDS index (worldgen/biomes.ts), 255 = sea / lake / unknown. */
  biome: Uint8Array;
  /** 0..255 soil fertility (128 when unknown). */
  soil: Uint8Array;
  /** Annual mean temperature, °C (rounded). */
  tMean: Int8Array;
  /** Annual rain, mm per month (mean of the two seasons). */
  rain: Uint16Array;
  /** 0..255 forest cover. */
  forest: Uint8Array;
  /** Prevailing wind per row, -1..1 (east / north). */
  windU: Float32Array;
  windV: Float32Array;
  /** Ore deposits / volcanoes from the world record, image px (empty on maps without one). */
  deposits: Array<{ x: number; y: number; ore: string; richness: number }>;
  volcanoes: Array<{ x: number; y: number; active: boolean }>;
  /** Optional area (image px polygon, flat [x0,y0,...]): only cells inside are settled / claimed. */
  area?: number[] | null;
  /** true when the grid came from a generated world's climate (false = layers only, climate guessed). */
  fromWorld: boolean;
}

// ------------------------------------------------------------------------------ result

export type SettlementTier = 'capital' | 'city' | 'town' | 'village';
export const SETTLEMENT_TIERS: readonly SettlementTier[] = ['capital', 'city', 'town', 'village'];

/** RR22: why each settlement is here (shows on the pin, shapes the name). */
export type SiteReason = 'harbour' | 'river-mouth' | 'confluence' | 'ford' | 'pass' | 'mine' | 'crossroads' | 'holy' | 'oasis' | 'farmland' | 'lake' | 'hill';

export interface Settlement {
  /** Stable within a run: `s<n>`, n by rank. The editor maps it to a pin id. */
  id: string;
  x: number;
  y: number;
  tier: SettlementTier;
  reason: SiteReason;
  /** Rough people count (shown rounded). */
  population: number;
  port: boolean;
  name: string;
  culture: number;
  /** Index into `kingdoms` / that kingdom's provinces, -1 = none. */
  kingdom: number;
  province: number;
  /** 0..1 habitability at the site. */
  score: number;
}

export type RoadClass = 'highway' | 'road' | 'track';

export interface Road {
  id: string;
  /** Polyline, flat image px (simplified). */
  points: number[];
  class: RoadClass;
  /** The settlements it joins (ids). */
  from: string;
  to: string;
}

export interface SeaLane {
  id: string;
  points: number[];
  from: string;
  to: string;
}

export type StrongholdKind = 'castle' | 'toll' | 'watchtower';
export type ChokeReason = 'pass' | 'bridge' | 'river-mouth' | 'border' | 'ford' | 'strait';

export interface Stronghold {
  id: string;
  x: number;
  y: number;
  kind: StrongholdKind;
  reason: ChokeReason;
  name: string;
  kingdom: number;
}

export interface Territory {
  /** Outer rings of the region (one per piece - a kingdom with islands has several), flat image px,
   * simplified, at least 3 points each, largest first. */
  rings: number[][];
  name: string;
  colour: string;
  /** Area in km² (canvas px² when the map has no km). */
  area: number;
  /** Image px where its name goes (the largest piece's pole of inaccessibility). */
  cx: number;
  cy: number;
}

export interface Kingdom extends Territory {
  capital: string;
  culture: number;
  provinces: Territory[];
}

export interface Culture extends Territory {
  /** The language's name, e.g. "Valdic". */
  language: string;
  /** Homeland seed, image px. */
  hx: number;
  hy: number;
}

export interface Landmark {
  id: string;
  x: number;
  y: number;
  kind: LandmarkKind;
  tier: LandmarkTier;
  name: string;
  /** One line: why it is here ("on the highest peak of the range", "on the old road"). */
  why: string;
}

export type PeopleLabelKind = 'kingdom' | 'province' | 'culture' | 'capital' | 'city' | 'town' | 'village' | 'stronghold' | 'landmark';

/** R1 / R2: a label placed for you. Spline points RELATIVE to (x, y) like LabelItem.spline. */
export interface PlacedLabel {
  kind: PeopleLabelKind;
  /** What it names: a settlement / stronghold / landmark id, or `k<i>` / `k<i>p<j>` / `c<i>`. */
  ref: string;
  text: string;
  x: number;
  y: number;
  /** Em size, image px. */
  size: number;
  /** Curved names (territories): Catmull-Rom points relative to (x, y). */
  spline?: number[];
  /** Straight labels. */
  rotation?: number;
  letterSpacing?: number;
  /** 1 = most important (shown at every zoom) .. 5 (only zoomed in) - R2 thinning. */
  tier: number;
}

/** What a single generator command re-makes (the rest of the run is recomputed, not written). */
export type PeoplePart = 'settlements' | 'roads' | 'seaLanes' | 'strongholds' | 'kingdoms' | 'cultures' | 'landmarks' | 'labels' | 'trade' | 'religions' | 'lairs' | 'ruins';
export const PEOPLE_PARTS: readonly PeoplePart[] = ['settlements', 'roads', 'seaLanes', 'strongholds', 'kingdoms', 'cultures', 'landmarks', 'labels', 'trade', 'religions', 'lairs', 'ruins'];

export interface PeopleResult {
  settings: PeopleSettings;
  settlements: Settlement[];
  roads: Road[];
  seaLanes: SeaLane[];
  strongholds: Stronghold[];
  kingdoms: Kingdom[];
  cultures: Culture[];
  landmarks: Landmark[];
  labels: PlacedLabel[];
  /** S7: economy, trade, faiths, lairs, ruins (societyTypes.ts). Not in `peopleFingerprint`. */
  society: SocietyResult;
  /** Per stage ms. */
  timings: Array<{ id: string; ms: number }>;
}

// ------------------------------------------------------------------------------ record (doc.people)

/** What the editor keeps in `doc.people` (omitted when the map was never settled): the settings and
 * a few kB of facts per generated thing, keyed by the DOCUMENT ids the editor gave them (pin /
 * territory / path ids), so a pin card can say why a town is here. Never the grid. */
export interface PeopleRecord {
  version: number;
  settings: PeopleSettings;
  settlements: Array<{ pinId: string; name: string; tier: SettlementTier; reason: SiteReason; population: number; port: boolean; culture: number; kingdom: number; province: number }>;
  kingdoms: Array<{ regionIds: string[]; name: string; factionId?: string; capital?: string; culture: number; areaKm2: number; provinces: Array<{ regionIds: string[]; name: string }> }>;
  cultures: Array<{ name: string; language: string; regionIds: string[] }>;
  strongholds: Array<{ pinId: string; name: string; kind: StrongholdKind; reason: ChokeReason; kingdom: number }>;
  landmarks: Array<{ pinId: string; name: string; kind: LandmarkKind; tier: LandmarkTier; why: string }>;
  roads: number;
  seaLanes: number;
  generatedAt: string;
}
