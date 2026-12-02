/** Plan 12 S1: the New map screen's model - pure data + pure maths, no React, no DOM.
 *
 * A KIND is what the DM is mapping (World, Continent, City, Dungeon level ...). It is a bundle of
 * defaults, not a mode: the mode (atlas / battlemap), the projection (a World is always a globe),
 * the real size it usually is, the pixel size, the grid, the theme, whether land is generated
 * today, and its PRESETS. A preset is a set of setting values with a random seed - so "Continent"
 * is a different continent every time (P2) - and the built-in Dungeon floor / Tavern are
 * starting layouts of Dungeon level / Building (P4).
 *
 * Kinds with no generator yet (Underdark, planar, point-crawl, cave, wilderness, ship) still
 * create a sensible blank map with their defaults and say so (`blankNote`); their generators
 * come in S13. The recipe a settings object turns into is `newMapPlan.ts`.
 *
 * Plan 12 S12: City and Town are SETTLEMENT kinds (`AtlasKind.city`): no land is generated -
 * Create runs the city generator (`city.generate`) with `NewMapSettings.city`, and the map's
 * name is the settlement's name.
 *
 * Plan 12 S2: World and Continent are `engine` kinds - their land is the world engine's
 * (`world.generate`: plates, collision mountains, volcanoes), set by `NewMapSettings.world`
 * (continents, sizes, islands, plates, volcanism) plus land % / coastline and Relief
 * (`worldSettingsOf`). The other land kinds keep today's landmass + elevation generators. */
import type { LandmassPattern } from '../procgen/landmass';
import type { BuiltinTemplateId } from '../templates/builtins';
import { MAGIC_DEFAULTS, magicSummary } from '../worldgen/magic/settings';
import type { MagicSettings } from '../worldgen/magic/types';
import { CITY_DEFAULTS, normalizeCitySettings } from '../worldgen/city/settings';
import type { CitySettings } from '../worldgen/city/types';
import { battleMapSquares, normalizeBattleSettings } from '../worldgen/battle/settings';
import type { BattleGenKind, BattleSettingsMap } from '../worldgen/battle/types';
import { erosionLabel, islandsLabel, lakesLabel, normalizeWorldSettings, rainfallLabel, riversLabel, temperatureLabel, volcanismLabel, WORLD_DEFAULTS, type WorldSettings } from '../worldgen/settings';

export type MapKindId =
  'world' | 'continent' | 'kingdom' | 'hex-crawl' | 'point-crawl' | 'sea-chart' | 'city' | 'town' | 'underdark' | 'planar' | 'dungeon' | 'cave' | 'wilderness' | 'building' | 'ship' | 'part-of-world' | 'templates' | 'import';

export type KindGroupId = 'lands' | 'settlements' | 'beyond' | 'battle' | 'start';

export const KIND_GROUPS: ReadonlyArray<{ id: KindGroupId; title: string }> = [
  { id: 'lands', title: 'Worlds and lands' },
  { id: 'settlements', title: 'Settlements' },
  { id: 'beyond', title: 'Below and beyond' },
  { id: 'battle', title: 'Battle maps' },
  { id: 'start', title: 'Start from' },
];

export type SizeUnit = 'km' | 'mi';
export type Relief = 'none' | 'some' | 'rugged';

export const KM_PER_MI = 1.609344;

export interface LandSettings {
  /** 5..95: the share of the surface that is land - hit exactly (landSolve.ts). */
  landPct: number;
  pattern: LandmassPattern;
  /** 0..1 coastline roughness. */
  roughness: number;
  /** 1..8 coastline detail (noise octaves): "Islands" in the UI - more detail breaks off more islets. */
  detail: number;
}

/** Plan 12 S4: the Climate group - the world engine's own climate settings (worldgen/settings.ts),
 * passed to `world.generate` as they are on engine kinds. On the other land kinds they shape only the
 * stand-in Climate and Biomes previews (`preview.ts` reads temperature - 14 as the shift and
 * rainfall x 2 as the wetness, which is what S1's `tempShift` / `wetness` were). */
export interface ClimateSettings {
  /** Mean surface temperature, °C (-5 ice age .. 30 hothouse; Earth 14). */
  temperature: number;
  /** 0..1 arid .. soaked (0.5 = Earth). */
  rainfall: number;
  /** Axial tilt, degrees 0..60 (Earth 23.5). */
  tilt: number;
  /** 0..4 moons (tides). */
  moons: number;
  /** -1..1 less .. more ice than the temperature alone gives. */
  iceCaps: number;
  /** Flat maps: latitudes of the top and bottom edges (a globe is always 90 .. -90). */
  latNorth: number;
  latSouth: number;
  /** Engine kinds: paint the biomes onto a "Biomes" texture layer. */
  paintBiomes: boolean;
}

/** What a preset says about the climate: anything left out is Earth's. The latitude span comes
 * from the kind, never the preset. */
export type ClimatePreset = Partial<Pick<ClimateSettings, 'temperature' | 'rainfall' | 'tilt' | 'moons' | 'iceCaps'>>;

/** Earth: 14 °C, Earth-like rain, 23.5° tilt, one moon, ice from the temperature alone. */
export const EARTH_CLIMATE: Omit<ClimateSettings, 'latNorth' | 'latSouth'> = {
  temperature: WORLD_DEFAULTS.temperature,
  rainfall: WORLD_DEFAULTS.rainfall,
  tilt: WORLD_DEFAULTS.tilt,
  moons: WORLD_DEFAULTS.moons,
  iceCaps: WORLD_DEFAULTS.iceCaps,
  paintBiomes: WORLD_DEFAULTS.paintBiomes,
};

/** A preset's climate on a kind: Earth + the preset + the kind's latitude span. */
export function presetClimate(preset: ClimatePreset | undefined, latitudes: [number, number]): ClimateSettings {
  return { ...EARTH_CLIMATE, ...preset, latNorth: latitudes[0], latSouth: latitudes[1] };
}

/** S1's preview-only shift + wetness, which the stand-in previews still read. */
export function climateShift(c: Pick<ClimateSettings, 'temperature' | 'rainfall'>): { tempShift: number; wetness: number } {
  return { tempShift: c.temperature - WORLD_DEFAULTS.temperature, wetness: c.rainfall * 2 };
}

/** Plan 12 S2: the world engine's shape settings a New map carries (engine kinds only). Land %
 * and coast roughness stay in `LandSettings`, mountains come from `Relief` - see `worldSettingsOf`. */
export interface EngineSettings {
  /** 1..12 major landmasses. */
  continents: number;
  /** 0..1: all about equal .. one giant. */
  sizeSpread: number;
  /** 0..1: none .. many. */
  islands: number;
  /** 4..24 tectonic plates. */
  plates: number;
  /** 0..1: none .. active. */
  volcanism: number;
  /** Plan 12 S3, 0..1: few big rivers .. dense networks (the Water group). */
  rivers: number;
  /** Plan 12 S3, 0..1: none .. many lakes (the Water group). */
  lakes: number;
  /** Plan 12 S3, 0..1: young and sharp .. old and worn (the Relief group, as in the mockup). */
  erosion: number;
}

export interface AtlasPreset {
  id: string;
  name: string;
  /** null = no land generated (an empty sea / blank sheet). */
  land: LandSettings | null;
  /** Engine kinds: the world engine's shape (ENGINE_DEFAULTS when omitted; other kinds ignore it). */
  world?: EngineSettings;
  relief: Relief;
  theme: string;
  /** Earth's for every field it leaves out (see `presetClimate`). */
  climate: ClimatePreset;
  /** The old built-ins put a compass rose in a corner; their presets keep it. */
  compass?: boolean;
  /** Plan 12 S12, settlement kinds: the city generator's settings this preset starts from (over
   * the kind's own `city` defaults). */
  city?: Partial<NewMapCity>;
}

export interface BattlePreset {
  id: string;
  name: string;
  /** A starting layout (the old built-in Dungeon floor / Tavern's commands), or null = empty. */
  layout: BuiltinTemplateId | null;
  /** Squares across x down this preset starts at (a building / ship preset: its own size). */
  squares: [number, number];
  description?: string;
  /** Plan 12 S13: a GENERATED preset - the kind's generator (`BattleKind.gen`) with these settings
   * (over its defaults; the seed is the map's). */
  gen?: Partial<BattleSettingsMap[BattleGenKind]>;
}

interface KindBase {
  id: MapKindId;
  group: KindGroupId;
  title: string;
  /** One line under the title. */
  description: string;
  /** Icon key for the rail (components/editor/newmap/kindIcons). */
  icon: string;
}

export interface AtlasKind extends KindBase {
  flavour: 'atlas';
  mode: 'atlas';
  projection: 'equirect' | 'flat';
  /** Real size across (flat) or round the equator (globe), in km. null = a diagram with no distances. */
  sizeKm: number | null;
  defaultUnit: SizeUnit;
  /** Width / height (globe: always 2). */
  aspect: number;
  /** Generates land today (landmass.generate at creation). */
  generates: boolean;
  /** Plan 12 S2: land comes from the world engine (one `world.generate`: plates, collision
   * mountains, volcanoes) instead of landmass.generate + elevation.generate. */
  engine?: boolean;
  /** Hex-crawl: a flat hex grid of this many miles per hex. */
  hexMiles?: number;
  startUnexplored: boolean;
  /** Preview climate: the latitudes the map spans, north to south (globe: 90..-90). */
  latitudes: [number, number];
  /** Preview kingdoms: how many realms the stand-in floods. */
  realms: number;
  presets: AtlasPreset[];
  /** Said plainly for kinds with no generator yet. */
  blankNote?: string;
  /** Plan 12 S12: a settlement kind - Create runs the city generator (`city.generate`) with these
   * defaults (CITY_DEFAULTS for anything left out; presets override). */
  city?: Partial<NewMapCity>;
  /** Plan 12 S13: the generator command Create runs after the land (hex-crawl terrain, point-crawl,
   * sea chart, Underdark, planar diagram) - with the map's seed and the generator's defaults. */
  kindGen?: 'hexcrawl.terrain' | 'pointcrawl.generate' | 'seachart.generate' | 'underdark.generate' | 'planar.generate';
}

export interface BattleKind extends KindBase {
  flavour: 'battle';
  mode: 'battlemap';
  /** Whole-map ground material (a shape under everything), or null for none. */
  ground: string | null;
  presets: BattlePreset[];
  blankNote?: string;
  /** Plan 12 S13: the kind's battle-map generator (presets with `gen` use it). */
  gen?: BattleGenKind;
}

export interface StartKind extends KindBase {
  flavour: 'start';
}

export type MapKind = AtlasKind | BattleKind | StartKind;

/** Presets that name no climate are Earth's (`presetClimate`). */
const EARTH: ClimatePreset = {};
const land = (landPct: number, pattern: LandmassPattern, roughness: number, detail: number): LandSettings => ({ landPct, pattern, roughness, detail });
/** Water and erosion stay at the engine's defaults unless a preset says otherwise. */
const world = (continents: number, sizeSpread: number, islands: number, plates: number, volcanism: number, water: Partial<Pick<EngineSettings, 'rivers' | 'lakes' | 'erosion'>> = {}): EngineSettings => ({
  continents,
  sizeSpread,
  islands,
  plates,
  volcanism,
  rivers: water.rivers ?? WORLD_DEFAULTS.rivers,
  lakes: water.lakes ?? WORLD_DEFAULTS.lakes,
  erosion: water.erosion ?? WORLD_DEFAULTS.erosion,
});
const blank = (theme: string): AtlasPreset => ({
  id: 'blank',
  name: 'Blank',
  land: null,
  relief: 'none',
  theme,
  climate: EARTH,
});
/** Plan 12 S12: a settlement preset - no land (the city generator lays its own site), the Paper
 * look, and the city settings it changes from the kind's defaults. */
const settlement = (id: string, name: string, city: Partial<NewMapCity>): AtlasPreset => ({
  id,
  name,
  land: null,
  relief: 'none',
  theme: 'paper',
  climate: EARTH,
  city,
});

export const MAP_KINDS: readonly MapKind[] = [
  {
    id: 'world',
    group: 'lands',
    flavour: 'atlas',
    mode: 'atlas',
    title: 'World',
    description: 'A whole planet, shown as a globe and flat.',
    icon: 'world',
    projection: 'equirect',
    sizeKm: 40000,
    defaultUnit: 'km',
    aspect: 2,
    generates: true,
    engine: true,
    startUnexplored: false,
    latitudes: [90, -90],
    realms: 8,
    presets: [
      {
        id: 'earth-like',
        name: 'Earth-like',
        land: land(30, 'continent', 0.55, 5),
        world: world(5, 0.5, 0.4, 9, 0.5),
        relief: 'some',
        theme: 'adventure',
        climate: EARTH,
      },
      {
        id: 'many-islands',
        name: 'Many islands',
        land: land(18, 'archipelago', 0.6, 5),
        world: world(8, 0.3, 0.9, 12, 0.7),
        relief: 'some',
        theme: 'eastward',
        climate: { temperature: 17, rainfall: 0.625 },
      },
      {
        id: 'supercontinent',
        name: 'Supercontinent',
        land: land(35, 'pangaea', 0.5, 4),
        world: world(1, 0.9, 0.25, 8, 0.4),
        relief: 'rugged',
        theme: 'feudal',
        climate: { temperature: 16, rainfall: 0.4 },
      },
      {
        id: 'ice-age',
        name: 'Ice age',
        land: land(38, 'continent', 0.5, 5),
        // Glaciers scour basins and grind ranges down: more lakes, older-looking mountains.
        world: world(4, 0.5, 0.35, 9, 0.3, { lakes: 0.7, erosion: 0.6 }),
        relief: 'rugged',
        theme: 'paper',
        climate: { temperature: 2, rainfall: 0.4, iceCaps: 0.5 },
      },
      {
        id: 'dry-world',
        name: 'Dry world',
        land: land(45, 'uniform', 0.55, 4),
        // Little rain: few, big rivers and few lakes (dry basins become salt flats).
        world: world(3, 0.6, 0.2, 10, 0.6, { rivers: 0.15, lakes: 0.15 }),
        relief: 'some',
        theme: 'terra',
        climate: { temperature: 20, rainfall: 0.2 },
      },
    ],
  },
  {
    id: 'continent',
    group: 'lands',
    flavour: 'atlas',
    mode: 'atlas',
    title: 'Continent',
    description: 'A few kingdoms on one landmass, with its seas.',
    icon: 'continent',
    projection: 'flat',
    sizeKm: 5000,
    defaultUnit: 'mi',
    aspect: 2,
    generates: true,
    engine: true,
    startUnexplored: false,
    latitudes: [62, 22],
    realms: 6,
    presets: [
      {
        id: 'continent',
        name: 'Continent',
        land: land(40, 'continent', 0.55, 5),
        world: world(1, 0.8, 0.4, 7, 0.4),
        relief: 'some',
        theme: 'adventure',
        climate: EARTH,
        compass: true,
      },
      {
        id: 'archipelago',
        name: 'Archipelago',
        land: land(22, 'archipelago', 0.6, 5),
        world: world(7, 0.3, 0.9, 9, 0.7),
        relief: 'some',
        theme: 'eastward',
        climate: { temperature: 18, rainfall: 0.6 },
        compass: true,
      },
      {
        id: 'one-island',
        name: 'One island',
        land: land(30, 'island', 0.5, 5),
        world: world(1, 1, 0.15, 5, 0.3),
        relief: 'some',
        theme: 'adventure',
        climate: EARTH,
      },
      {
        id: 'coastal',
        name: 'Coastal',
        land: land(55, 'uniform', 0.65, 5),
        world: world(2, 0.75, 0.4, 7, 0.4),
        relief: 'some',
        theme: 'feudal',
        climate: EARTH,
      },
      { ...blank('adventure'), name: 'Empty sea' },
    ],
  },
  {
    id: 'kingdom',
    group: 'lands',
    flavour: 'atlas',
    mode: 'atlas',
    title: 'Kingdom or region',
    description: 'One realm, mostly land, with edges that run off the map.',
    icon: 'kingdom',
    projection: 'flat',
    sizeKm: 1000,
    defaultUnit: 'mi',
    aspect: 1.5,
    generates: true,
    startUnexplored: false,
    latitudes: [50, 38],
    realms: 5,
    presets: [
      {
        id: 'heartland',
        name: 'Heartland',
        land: land(88, 'uniform', 0.5, 5),
        relief: 'some',
        theme: 'feudal',
        climate: EARTH,
      },
      {
        id: 'coast-hinterland',
        name: 'Coast and hinterland',
        land: land(68, 'uniform', 0.55, 5),
        relief: 'some',
        theme: 'adventure',
        climate: EARTH,
      },
      {
        id: 'lakes-marsh',
        name: 'Lakes and marsh',
        land: land(76, 'uniform', 0.7, 6),
        relief: 'none',
        theme: 'worn',
        climate: { rainfall: 0.7 },
      },
      {
        id: 'highlands',
        name: 'Highlands',
        land: land(90, 'uniform', 0.6, 5),
        relief: 'rugged',
        theme: 'feudal',
        climate: { temperature: 11 },
      },
      blank('feudal'),
    ],
  },
  {
    id: 'hex-crawl',
    group: 'lands',
    flavour: 'atlas',
    mode: 'atlas',
    title: 'Hex-crawl',
    description: 'A local area for exploration play: 6-mile hexes, starting unexplored.',
    icon: 'hex',
    projection: 'flat',
    sizeKm: 120 * KM_PER_MI,
    defaultUnit: 'mi',
    aspect: 1.5,
    generates: true,
    hexMiles: 6,
    kindGen: 'hexcrawl.terrain',
    startUnexplored: true,
    latitudes: [50, 46],
    realms: 3,
    presets: [
      {
        id: 'frontier',
        name: 'Wild frontier',
        land: land(90, 'uniform', 0.5, 5),
        relief: 'some',
        theme: 'worn',
        climate: EARTH,
      },
      {
        id: 'coastal-frontier',
        name: 'Coastal frontier',
        land: land(65, 'uniform', 0.55, 5),
        relief: 'some',
        theme: 'adventure',
        climate: EARTH,
      },
      blank('worn'),
    ],
  },
  {
    id: 'point-crawl',
    group: 'lands',
    flavour: 'atlas',
    mode: 'atlas',
    title: 'Point-crawl',
    description: 'Sites joined by paths with travel times.',
    icon: 'point',
    projection: 'flat',
    sizeKm: 60 * KM_PER_MI,
    defaultUnit: 'mi',
    aspect: 1.5,
    generates: false,
    kindGen: 'pointcrawl.generate',
    startUnexplored: false,
    latitudes: [50, 46],
    realms: 2,
    presets: [blank('worn')],
  },
  {
    id: 'sea-chart',
    group: 'lands',
    flavour: 'atlas',
    mode: 'atlas',
    title: 'Sea chart',
    description: 'Coasts, open water, rhumb lines and ports.',
    icon: 'sea',
    projection: 'flat',
    sizeKm: 2000,
    defaultUnit: 'mi',
    aspect: 1.5,
    generates: true,
    kindGen: 'seachart.generate',
    startUnexplored: false,
    latitudes: [42, 20],
    realms: 3,
    presets: [
      {
        id: 'island-waters',
        name: 'Island waters',
        land: land(18, 'archipelago', 0.6, 5),
        relief: 'none',
        theme: 'eastward',
        climate: { temperature: 17, rainfall: 0.55 },
      },
      {
        id: 'long-coast',
        name: 'Long coast',
        land: land(35, 'uniform', 0.6, 5),
        relief: 'none',
        theme: 'adventure',
        climate: EARTH,
      },
      { ...blank('eastward'), name: 'Open sea' },
    ],
  },
  {
    id: 'city',
    group: 'settlements',
    flavour: 'atlas',
    mode: 'atlas',
    title: 'City',
    description: 'Walls, gates, districts, streets, docks, a castle and a market.',
    icon: 'city',
    projection: 'flat',
    sizeKm: 3 * KM_PER_MI,
    defaultUnit: 'mi',
    aspect: 1.5,
    generates: false,
    startUnexplored: false,
    latitudes: [48, 46],
    realms: 1,
    city: { size: 'city', site: 'river', defences: 'walls', layout: 'organic', districts: ['temple', 'noble', 'docks', 'craft', 'slums', 'outside'], density: 0.65, landmarks: 2, topTier: 3 },
    presets: [
      settlement('river-city', 'Walled river city', {}),
      settlement('harbour', 'Harbour city', { site: 'coast' }),
      settlement('capital', 'Planned capital', { layout: 'grid', defences: 'citadel', density: 0.7 }),
      settlement('hill-city', 'Hilltop stronghold', { site: 'hilltop', layout: 'radial', defences: 'citadel', districts: ['temple', 'noble', 'craft', 'outside'] }),
    ],
  },
  {
    id: 'town',
    group: 'settlements',
    flavour: 'atlas',
    mode: 'atlas',
    title: 'Town or village',
    description: 'A crossroads, an inn, a temple and the farms around them.',
    icon: 'town',
    projection: 'flat',
    sizeKm: 0.75 * KM_PER_MI,
    defaultUnit: 'mi',
    aspect: 1.5,
    generates: false,
    startUnexplored: false,
    latitudes: [48, 46],
    realms: 1,
    city: { size: 'village', site: 'crossroads', defences: 'palisade', layout: 'organic', districts: ['temple', 'outside'], density: 0.4, landmarks: 1, topTier: 4 },
    presets: [
      settlement('crossroads-village', 'Crossroads village', {}),
      settlement('fishing-village', 'Fishing village', { site: 'coast', defences: 'none', districts: ['docks', 'outside'] }),
      settlement('market-town', 'Walled market town', { size: 'town', site: 'river', defences: 'walls', districts: ['temple', 'craft', 'slums', 'outside'], density: 0.6, landmarks: 2 }),
      settlement('hamlet', 'Hamlet', { size: 'hamlet', site: 'plain', defences: 'none', districts: ['outside'], density: 0.25, topTier: 5 }),
    ],
  },
  {
    id: 'underdark',
    group: 'beyond',
    flavour: 'atlas',
    mode: 'atlas',
    title: 'Underdark',
    description: 'Tunnels, chambers, underground lakes and fungus forests.',
    icon: 'underdark',
    projection: 'flat',
    sizeKm: 200 * KM_PER_MI,
    defaultUnit: 'mi',
    aspect: 1.5,
    generates: false,
    kindGen: 'underdark.generate',
    startUnexplored: true,
    latitudes: [48, 46],
    realms: 3,
    presets: [blank('black-white')],
  },
  {
    id: 'planar',
    group: 'beyond',
    flavour: 'atlas',
    mode: 'atlas',
    title: 'Planar diagram',
    description: 'The Great Wheel, the Astral Sea or your own cosmos: linked planes, no distances.',
    icon: 'planar',
    projection: 'flat',
    sizeKm: null,
    defaultUnit: 'mi',
    aspect: 1,
    generates: false,
    startUnexplored: false,
    latitudes: [0, 0],
    realms: 1,
    kindGen: 'planar.generate',
    presets: [blank('imagination')],
  },
  {
    id: 'dungeon',
    group: 'battle',
    flavour: 'battle',
    mode: 'battlemap',
    title: 'Dungeon level',
    description: 'Rooms, corridors, doors, secrets and traps, in 5 ft squares.',
    icon: 'dungeon',
    ground: null,
    gen: 'dungeon',
    presets: [
      { id: 'stone-halls', name: 'Stone halls', layout: null, squares: [40, 30], gen: { style: 'stone' }, description: 'Flagstone rooms on bent corridors, a few traps and secret doors.' },
      { id: 'crypt', name: 'Crypt', layout: null, squares: [36, 28], gen: { style: 'crypt', rooms: 12, roomSize: 'small', corridors: 'straight', lit: 0.3, traps: 2 }, description: 'Small vaults on straight passages, candles, bones and traps.' },
      { id: 'mine', name: 'Old mine', layout: null, squares: [44, 32], gen: { style: 'mine', rooms: 8, corridors: 'winding', loops: 0.5, lit: 0.6, secretDoors: 0.05 }, description: 'Winding shafts between rough workings, lanterns and rubble.' },
      { id: 'empty', name: 'Empty', layout: null, squares: [40, 30] },
      {
        id: 'three-rooms',
        name: 'Three rooms',
        layout: 'dungeon',
        squares: [24, 24],
        description: 'Three flagstone rooms on a corridor, walled, with doors (one secret) and torches.',
      },
    ],
  },
  {
    id: 'cave',
    group: 'battle',
    flavour: 'battle',
    mode: 'battlemap',
    title: 'Cave',
    description: 'Natural caverns on a rock floor.',
    icon: 'cave',
    ground: 'rock',
    gen: 'cave',
    presets: [
      { id: 'caverns', name: 'Caverns', layout: null, squares: [40, 30], gen: {}, description: 'Linked chambers with pools, a ledge and some glowing fungus.' },
      { id: 'tunnels', name: 'Twisting tunnels', layout: null, squares: [40, 30], gen: { openness: 0.25, twistiness: 0.75, water: 0.15, levels: 0, fungus: 0.1 }, description: 'Narrow, ragged passages - good for a chase.' },
      { id: 'grotto', name: 'Flooded grotto', layout: null, squares: [36, 28], gen: { openness: 0.7, twistiness: 0.35, water: 0.75, levels: 2, fungus: 0.6 }, description: 'Wide caverns round a lake, ledges and lots of fungus light.' },
      { id: 'empty', name: 'Empty', layout: null, squares: [40, 30] },
    ],
  },
  {
    id: 'wilderness',
    group: 'battle',
    flavour: 'battle',
    mode: 'battlemap',
    title: 'Wilderness',
    description: 'A clearing, a river crossing, a road ambush.',
    icon: 'wilderness',
    ground: 'grass',
    gen: 'wilderness',
    presets: [
      { id: 'clearing', name: 'Forest clearing', layout: null, squares: [30, 20], gen: { scene: 'clearing' }, description: 'An open glade ringed by trees.' },
      { id: 'road', name: 'Road ambush', layout: null, squares: [32, 20], gen: { scene: 'road', trees: 0.6 }, description: 'A road through cover, with ambush spots marked for you.' },
      { id: 'river-crossing', name: 'River crossing', layout: null, squares: [30, 22], gen: { scene: 'river-crossing' }, description: 'A river with a ford or a bridge.' },
      { id: 'ruin', name: 'Ruin', layout: null, squares: [30, 22], gen: { scene: 'ruin', trees: 0.35, rocks: 0.5 }, description: 'Broken walls (they block sight) and rubble.' },
      { id: 'camp', name: 'Camp', layout: null, squares: [28, 20], gen: { scene: 'camp', trees: 0.45 }, description: 'Tents round a campfire.' },
      { id: 'empty', name: 'Empty', layout: null, squares: [30, 20] },
    ],
  },
  {
    id: 'building',
    group: 'battle',
    flavour: 'battle',
    mode: 'battlemap',
    title: 'Building',
    description: 'Taverns, temples, manors and towers; floors for each storey.',
    icon: 'building',
    ground: null,
    gen: 'building',
    presets: [
      { id: 'inn', name: 'Inn', layout: null, squares: [18, 14], gen: { use: 'inn', widthSq: 14, heightSq: 10, storeys: 2, cellar: true }, description: 'Common room and kitchen, guest rooms upstairs, a cellar.' },
      { id: 'manor', name: 'Manor', layout: null, squares: [24, 18], gen: { use: 'manor', widthSq: 20, heightSq: 14, storeys: 2, cellar: true }, description: 'Hall, dining room, parlour; bedchambers above.' },
      { id: 'temple', name: 'Temple', layout: null, squares: [18, 24], gen: { use: 'temple', widthSq: 14, heightSq: 20, storeys: 1, cellar: true }, description: 'Nave and sanctum, a crypt below.' },
      { id: 'tower', name: "Wizard's tower", layout: null, squares: [12, 12], gen: { use: 'tower', widthSq: 8, heightSq: 8, storeys: 4, cellar: false }, description: 'Four storeys of stairs, studies and stores.' },
      { id: 'empty', name: 'Empty', layout: null, squares: [24, 18] },
      {
        id: 'tavern',
        name: 'Tavern',
        layout: 'tavern',
        squares: [18, 14],
        description: 'A plank-floored common room with a kitchen, a front door, a hearth and lanterns.',
      },
    ],
  },
  {
    id: 'ship',
    group: 'battle',
    flavour: 'battle',
    mode: 'battlemap',
    title: 'Ship',
    description: 'Ships, airships and wagons, with decks as floors.',
    icon: 'ship',
    ground: 'water',
    gen: 'ship',
    presets: [
      { id: 'sloop', name: 'Sloop', layout: null, squares: [22, 11], gen: { vessel: 'sloop', decks: 1, surround: 'sea' }, description: 'One mast, an aft cabin and a lower deck.' },
      { id: 'galleon', name: 'Galleon', layout: null, squares: [38, 15], gen: { vessel: 'galleon', decks: 2, surround: 'sea' }, description: 'Three masts and two decks below.' },
      { id: 'longship', name: 'Longship', layout: null, squares: [30, 11], gen: { vessel: 'longship', decks: 0, surround: 'sea' }, description: 'One open deck of oars and shields.' },
      { id: 'airship', name: 'Airship', layout: null, squares: [30, 13], gen: { vessel: 'airship', decks: 1, surround: 'sky' }, description: 'A hull in the clouds, its engine glowing.' },
      { id: 'docked', name: 'At the quay', layout: null, squares: [30, 20], gen: { vessel: 'brig', decks: 1, surround: 'dock' }, description: 'A brig moored at a quay.' },
      { id: 'empty', name: 'Empty', layout: null, squares: [40, 16] },
    ],
  },
  {
    id: 'part-of-world',
    group: 'start',
    flavour: 'start',
    title: 'Part of my world',
    description: 'A detailed map of an area of one of your maps.',
    icon: 'part',
  },
  {
    id: 'templates',
    group: 'start',
    flavour: 'start',
    title: 'My templates',
    description: 'Start from a map you saved as a template.',
    icon: 'templates',
  },
  {
    id: 'import',
    group: 'start',
    flavour: 'start',
    title: 'Import',
    description: 'Bring in a Universal VTT file or a Wonderdraft map.',
    icon: 'import',
  },
];

const BY_ID = new Map(MAP_KINDS.map((k) => [k.id, k]));

export function mapKind(id: MapKindId): MapKind {
  const k = BY_ID.get(id);
  if (!k) throw new Error(`No map kind "${id}".`);
  return k;
}

export const kindsInGroup = (group: KindGroupId): MapKind[] => MAP_KINDS.filter((k) => k.group === group);

/** The kind New map opens on: a World for atlas callers, a Dungeon level for battlemap ones. */
export const initialKind = (mode: 'atlas' | 'battlemap'): MapKindId => (mode === 'battlemap' ? 'dungeon' : 'world');

/** "No generator yet - starts blank with ..." for kinds that don't generate today, else null. */
export function blankNote(kind: MapKind, s?: NewMapSettings): string | null {
  if (kind.flavour === 'start') return null;
  if (kind.flavour === 'atlas' && kind.generates) return null;
  if (kind.flavour === 'atlas' && kind.city) return null;
  if (kind.flavour === 'atlas' && kind.kindGen) return null;
  if (kind.flavour === 'battle' && kind.presets.length > 1) return null;
  let defaults: string;
  if (kind.flavour === 'battle') {
    const sq = s ? `${s.squaresX} × ${s.squaresY}` : `${kind.presets[0].squares[0]} × ${kind.presets[0].squares[1]}`;
    defaults = `${sq} squares${kind.ground ? `, ${kind.ground.replace(/-/g, ' ')} ground` : ''}`;
  } else {
    const size = kind.sizeKm == null ? 'no distances' : `${fmtNum(displaySize(kind.sizeKm, kind.defaultUnit))} ${kind.defaultUnit} across`;
    defaults = `${size}, ${themeLabel(kind.presets[0].theme)} look${kind.startUnexplored ? ', unexplored' : ''}`;
  }
  const extra = kind.flavour === 'atlas' && kind.blankNote ? ` ${kind.blankNote}` : '';
  return `No generator yet - starts blank with ${defaults}.${extra}`;
}

const THEME_NAMES: Record<string, string> = {
  adventure: 'Adventure',
  'black-white': 'Black & White',
  eastward: 'Eastward',
  feudal: 'Feudal',
  imagination: 'Imagination',
  paper: 'Paper',
  pastel: 'Pastel',
  terra: 'Terra',
  worn: 'Worn',
};
export const themeLabel = (id: string): string => THEME_NAMES[id] ?? id;

// ------------------------------------------------------------------------------ settings

export interface NewMapSettings {
  kind: MapKindId;
  preset: string;
  seed: number;
  // atlas
  land: LandSettings | null;
  /** Engine kinds with land: the world engine's shape (null otherwise). */
  world: EngineSettings | null;
  relief: Relief;
  climate: ClimateSettings;
  theme: string;
  startUnexplored: boolean;
  /** Plan 12 S6: engine kinds' "Life and people" - settle the world after generating it. null = Off
   * (the default; "Off by default; turn it on when you want it"). */
  people: NewMapPeople | null;
  /** Plan 12 S8: engine kinds' optional Magic stage, woven after People. null = Off (the default). */
  magic: NewMapMagic | null;
  /** Plan 12 S12: settlement kinds' city generator settings (the seed is the map's). Absent on every
   * other kind. */
  city?: NewMapCity;
  /** Real size across / round the equator, km (null on a diagram). */
  sizeKm: number | null;
  unit: SizeUnit;
  /** Long side in px (globe: the width). */
  pxLong: number;
  /** Width / height (globe: 2). */
  aspect: number;
  // battle
  /** Plan 12 S13: a generated battle map - the kind's generator and its settings (the seed is the
   * map's; dungeon / cave / wilderness take their size from squaresX / squaresY). null / absent =
   * an empty grid or a starting layout. */
  battleGen?: NewMapBattleGen | null;
  layout: BuiltinTemplateId | null;
  squaresX: number;
  squaresY: number;
  pxPerSquare: number;
  ground: string | null;
}

export const DEFAULT_PX_PER_SQUARE = 140;

/** A kind's settings at its first preset. `pxLong` comes from the hardware profile (8K, 4K on Low). */
export function defaultSettings(kindId: MapKindId, opts: { pxLong: number; seed: number }): NewMapSettings {
  const kind = mapKind(kindId);
  const base: NewMapSettings = {
    kind: kindId,
    preset: '',
    seed: opts.seed,
    land: null,
    world: null,
    relief: 'none',
    climate: presetClimate(EARTH, kind.flavour === 'atlas' ? kind.latitudes : [90, -90]),
    theme: 'adventure',
    startUnexplored: false,
    people: null,
    magic: null,
    sizeKm: null,
    unit: 'mi',
    pxLong: opts.pxLong,
    aspect: 1.5,
    layout: null,
    squaresX: 30,
    squaresY: 30,
    pxPerSquare: DEFAULT_PX_PER_SQUARE,
    ground: null,
  };
  if (kind.flavour === 'atlas') {
    Object.assign(base, {
      sizeKm: kind.sizeKm,
      unit: kind.defaultUnit,
      aspect: kind.aspect,
      startUnexplored: kind.startUnexplored,
    });
  } else if (kind.flavour === 'battle') {
    base.ground = kind.ground;
  }
  if (kind.flavour === 'start') return base;
  return applyPreset(base, kind.presets[0].id);
}

/** Apply a preset of the settings' kind (keeps the seed, size and name - a preset is a look and a
 * shape, not a new map). Unknown ids leave the settings as they are. */
export function applyPreset(s: NewMapSettings, presetId: string): NewMapSettings {
  const kind = mapKind(s.kind);
  if (kind.flavour === 'atlas') {
    const p = kind.presets.find((x) => x.id === presetId);
    if (!p) return s;
    return {
      ...s,
      preset: p.id,
      land: p.land ? { ...p.land } : null,
      world: kind.engine && p.land ? { ...(p.world ?? ENGINE_DEFAULTS) } : null,
      relief: p.relief,
      theme: p.theme,
      // the latitude span and Paint biomes are where and how, not the preset's shape: kept
      climate: { ...presetClimate(p.climate, [s.climate.latNorth, s.climate.latSouth]), paintBiomes: s.climate.paintBiomes },
      ...(kind.city ? { city: cityOf(kind.city, p.city) } : {}),
    };
  }
  if (kind.flavour === 'battle') {
    const p = kind.presets.find((x) => x.id === presetId);
    if (!p) return s;
    if (p.gen && kind.gen) {
      const battleGen = battleGenOf(kind.gen, p.gen);
      const [squaresX, squaresY] = battleGenSquares(battleGen, p.squares);
      return { ...s, preset: p.id, layout: null, battleGen, ground: null, squaresX, squaresY };
    }
    return {
      ...s,
      preset: p.id,
      layout: p.layout,
      battleGen: null,
      ground: kind.ground,
      squaresX: p.squares[0],
      squaresY: p.squares[1],
    };
  }
  return s;
}

// ------------------------------------------------------------------------------ world engine (S2)

/** Engine settings for an engine preset that names none (WORLD_DEFAULTS' shape). */
export const ENGINE_DEFAULTS: EngineSettings = {
  continents: 4,
  sizeSpread: 0.45,
  islands: 0.4,
  plates: 9,
  volcanism: 0.5,
  rivers: WORLD_DEFAULTS.rivers,
  lakes: WORLD_DEFAULTS.lakes,
  erosion: WORLD_DEFAULTS.erosion,
};

/** Relief -> the engine's 0..1 mountains. */
export const RELIEF_MOUNTAINS: Record<Relief, number> = { none: 0.1, some: 0.55, rugged: 0.9 };

/** True when the settings' kind makes its land with the world engine. */
export function usesEngine(s: Pick<NewMapSettings, 'kind'>): boolean {
  const k = mapKind(s.kind);
  return k.flavour === 'atlas' && !!k.engine;
}

/** The world engine's settings for a New map (null = not an engine kind, or no land). Land % and
 * coast roughness come from the Land group, mountains from Relief, the climate from the Climate
 * group (S4), the seed is the map's. */
export function worldSettingsOf(s: NewMapSettings): WorldSettings | null {
  if (!usesEngine(s) || !s.land || !s.world) return null;
  const c = s.climate;
  return normalizeWorldSettings({
    temperature: c.temperature,
    rainfall: c.rainfall,
    tilt: c.tilt,
    moons: c.moons,
    iceCaps: c.iceCaps,
    latNorth: c.latNorth,
    latSouth: c.latSouth,
    paintBiomes: c.paintBiomes,
    seed: s.seed >>> 0,
    landPct: s.land.landPct,
    continents: s.world.continents,
    sizeSpread: s.world.sizeSpread,
    islands: s.world.islands,
    plates: s.world.plates,
    volcanism: s.world.volcanism,
    rivers: s.world.rivers,
    lakes: s.world.lakes,
    erosion: s.world.erosion,
    mountains: RELIEF_MOUNTAINS[s.relief],
    roughness: s.land.roughness,
  });
}

/** Engine kinds' closed Land line: "34% land · 4 continents · some islands". */
export function engineLandSummary(l: LandSettings | null, w: EngineSettings | null): string {
  if (!l || !w) return 'No land';
  const isl = islandsLabel(w.islands).toLowerCase();
  return `${Math.round(l.landPct)}% land · ${w.continents} ${w.continents === 1 ? 'continent' : 'continents'} · ${isl === 'none' ? 'no' : isl} islands`;
}

const RELIEF_SHORT: Record<Relief, string> = { none: 'gentle', some: 'mountains', rugged: 'rugged' };

/** Engine kinds' closed Relief line: "9 plates · some volcanoes · rugged, weathered". */
export function engineReliefSummary(w: EngineSettings | null, relief: Relief): string {
  if (!w) return RELIEF_LABEL[relief];
  const v = volcanismLabel(w.volcanism);
  return `${w.plates} plates · ${v === 'active' ? 'active volcanoes' : v} · ${RELIEF_SHORT[relief]}, ${erosionLabel(w.erosion)}`;
}

/** Engine kinds' closed Water line: "Some rivers · some lakes". */
export function engineWaterSummary(w: EngineSettings | null): string {
  if (!w) return 'No land';
  const r = riversLabel(w.rivers);
  const l = lakesLabel(w.lakes);
  return `${r.replace(/^./, (c) => c.toUpperCase())} rivers · ${l === 'none' ? 'no' : l} lakes`;
}

export function presetsOf(kind: MapKind): Array<AtlasPreset | BattlePreset> {
  return kind.flavour === 'start' ? [] : kind.presets;
}

// ------------------------------------------------------------------------------ size & scale

export const GLOBE_WIDTHS = [4096, 8192, 16384] as const;
export const FLAT_LONG_SIDES = [2048, 4096, 8192, 16384] as const;
export const ASPECTS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 2, label: 'Wide 2:1' },
  { value: 1.5, label: 'Landscape 3:2' },
  { value: Math.SQRT2, label: 'Paper (A-size)' },
  { value: 1, label: 'Square' },
  { value: 2 / 3, label: 'Portrait 2:3' },
];

/** Canvas size in px. Globe: W x W/2. Flat atlas: the long side is `pxLong`. Battle: squares x px. */
export function canvasSize(s: NewMapSettings): {
  width: number;
  height: number;
} {
  const kind = mapKind(s.kind);
  if (kind.flavour === 'battle')
    return {
      width: s.squaresX * s.pxPerSquare,
      height: s.squaresY * s.pxPerSquare,
    };
  if (kind.flavour === 'atlas' && kind.projection === 'equirect') return { width: s.pxLong, height: s.pxLong / 2 };
  const a = s.aspect > 0 ? s.aspect : 1;
  return a >= 1 ? { width: s.pxLong, height: Math.max(1, Math.round(s.pxLong / a)) } : { width: Math.max(1, Math.round(s.pxLong * a)), height: s.pxLong };
}

/** km -> the unit shown. */
export const displaySize = (km: number, unit: SizeUnit): number => (unit === 'mi' ? km / KM_PER_MI : km);
/** The unit typed -> km. */
export const toKm = (value: number, unit: SizeUnit): number => (unit === 'mi' ? value * KM_PER_MI : value);

/** Real km per canvas px (null on a diagram). */
export function kmPerPixel(s: NewMapSettings): number | null {
  if (s.sizeKm == null) return null;
  const { width } = canvasSize(s);
  return width > 0 ? s.sizeKm / width : null;
}

/** `units` for the document: the chosen unit per px. */
export function documentUnits(s: NewMapSettings): {
  name: SizeUnit;
  perPixel: number;
} {
  const km = kmPerPixel(s);
  // A diagram has no distances; it still needs a unit, so 1 px = 1 mi (nothing measures it).
  if (km == null) return { name: 'mi', perPixel: 1 };
  return { name: s.unit, perPixel: displaySize(km, s.unit) };
}

/** 4900 -> "4,900"; 4.86 -> "4.9"; 0.37 -> "0.37". */
export function fmtNum(v: number): string {
  if (!Number.isFinite(v)) return '-';
  const a = Math.abs(v);
  const digits = a >= 100 ? 0 : a >= 10 ? 1 : a >= 1 ? 1 : a >= 0.1 ? 2 : 3;
  return v.toLocaleString('en-US', { maximumFractionDigits: digits });
}

/** "4.9 km per pixel", "0.37 mi per pixel", small scales in m / ft ("2.3 ft per pixel"). */
export function perPixelText(kmPerPx: number | null, unit: SizeUnit, short = false): string {
  const per = short ? '/px' : ' per pixel';
  if (kmPerPx == null) return short ? 'no scale' : 'no distances';
  const v = displaySize(kmPerPx, unit);
  if (v >= 0.1) return `${fmtNum(v)} ${unit}${per}`;
  if (unit === 'km') return `${fmtNum(kmPerPx * 1000)} m${per}`;
  return `${fmtNum((kmPerPx / KM_PER_MI) * 5280)} ft${per}`;
}

/** "8,192 × 4,096 px · 4.9 km per pixel" (battle: "· 5 ft squares"). */
export function scaleLine(s: NewMapSettings): string {
  const { width, height } = canvasSize(s);
  const px = `${width.toLocaleString('en-US')} × ${height.toLocaleString('en-US')} px`;
  if (mapKind(s.kind).flavour === 'battle') return `${px} · ${s.pxPerSquare} px per 5 ft square`;
  return `${px} · ${perPixelText(kmPerPixel(s), s.unit)}`;
}

const PLANETS: ReadonlyArray<{ name: string; km: number }> = [
  { name: "the Moon's", km: 10921 },
  { name: "Mercury's", km: 15329 },
  { name: "Mars's", km: 21344 },
  { name: "Earth's", km: 40075 },
];

/** "about Earth's size", "about Mars's size", "about 2.5 × Earth's size". */
export function planetHint(equatorKm: number): string {
  if (!(equatorKm > 0)) return '';
  const earth = 40075;
  if (equatorKm > earth * 1.15) return `about ${fmtNum(equatorKm / earth)} × Earth's size`;
  if (equatorKm < PLANETS[0].km * 0.6) return 'smaller than the Moon';
  let best = PLANETS[0];
  let bestD = Infinity;
  for (const p of PLANETS) {
    const d = Math.abs(Math.log(equatorKm / p.km));
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return `about ${best.name} size`;
}

/** Real places to compare an area with (km²). */
export const AREA_COMPARISONS: ReadonlyArray<{ name: string; km2: number }> = [
  { name: 'Manhattan', km2: 59 },
  { name: 'Malta', km2: 316 },
  { name: 'Mallorca', km2: 3640 },
  { name: 'Cyprus', km2: 9251 },
  { name: 'Wales', km2: 20779 },
  { name: 'Ireland', km2: 84421 },
  { name: 'Iceland', km2: 103000 },
  { name: 'Great Britain', km2: 209331 },
  { name: 'New Zealand', km2: 268021 },
  { name: 'Japan', km2: 377975 },
  { name: 'Spain', km2: 505990 },
  { name: 'Madagascar', km2: 587041 },
  { name: 'France', km2: 643801 },
  { name: 'Texas', km2: 695662 },
  { name: 'Mexico', km2: 1964375 },
  { name: 'Greenland', km2: 2166086 },
  { name: 'India', km2: 3287263 },
  { name: 'Australia', km2: 7688287 },
  { name: 'Europe', km2: 10180000 },
  { name: 'Antarctica', km2: 14200000 },
  { name: 'South America', km2: 17840000 },
  { name: 'North America', km2: 24709000 },
  { name: 'Africa', km2: 30370000 },
  { name: 'Asia', km2: 44579000 },
];

/** The nearest real place by area (log scale): "about Africa". Empty for nothing. */
export function areaComparison(km2: number): string {
  if (!(km2 > 0)) return '';
  let best = AREA_COMPARISONS[0];
  let bestD = Infinity;
  for (const c of AREA_COMPARISONS) {
    const d = Math.abs(Math.log(km2 / c.km2));
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  if (km2 > AREA_COMPARISONS[AREA_COMPARISONS.length - 1].km2 * 1.6) return 'bigger than Asia';
  return `about ${best.name}`;
}

/** "31 M km²", "640,000 km²", "12 mi²". */
export function areaText(km2: number, unit: SizeUnit): string {
  const v = unit === 'mi' ? km2 / (KM_PER_MI * KM_PER_MI) : km2;
  if (v >= 1e6) return `${fmtNum(v / 1e6)} M ${unit}²`;
  return `${Math.round(v).toLocaleString('en-US')} ${unit}²`;
}

/** The Size group's closed line: "40,000 km equator · 4.9 km/px". */
export function sizeSummary(s: NewMapSettings): string {
  const kind = mapKind(s.kind);
  if (kind.flavour === 'battle') return `${s.squaresX} × ${s.squaresY} squares · ${s.pxPerSquare} px`;
  const { width, height } = canvasSize(s);
  if (s.sizeKm == null) return `${width.toLocaleString('en-US')} × ${height.toLocaleString('en-US')} px · no distances`;
  const what = kind.flavour === 'atlas' && kind.projection === 'equirect' ? 'equator' : 'across';
  return `${fmtNum(displaySize(s.sizeKm, s.unit))} ${s.unit} ${what} · ${perPixelText(kmPerPixel(s), s.unit, true)}`;
}

/** Hex-crawl: image px per hex (flat-to-flat) for the kind's hex size, clamped to grid.set's range. */
export function hexPx(s: NewMapSettings): number | null {
  const kind = mapKind(s.kind);
  if (kind.flavour !== 'atlas' || !kind.hexMiles) return null;
  const km = kmPerPixel(s);
  if (!km) return null;
  return Math.min(2048, Math.max(8, Math.round((kind.hexMiles * KM_PER_MI) / km)));
}

export const RELIEF_LABEL: Record<Relief, string> = {
  none: 'No mountains',
  some: 'Some mountains',
  rugged: 'Rugged',
};

/** elevation.generate arguments for a relief setting (null = none). `width` = canvas px. */
export function reliefArgs(
  relief: Relief,
  seed: number,
  width: number,
): {
  seed: number;
  ruggedness: number;
  steepness: number;
  rangePx: number;
} | null {
  if (relief === 'none') return null;
  const rangePx = Math.min(8192, Math.max(64, Math.round((900 * width) / 8192)));
  return relief === 'rugged' ? { seed, ruggedness: 0.85, steepness: 0.65, rangePx } : { seed, ruggedness: 0.5, steepness: 0.45, rangePx };
}

/** "62° N" / "20° S" / "Equator". */
export function latitudeText(lat: number): string {
  const a = Math.round(Math.abs(lat));
  return a === 0 ? 'Equator' : `${a}° ${lat > 0 ? 'N' : 'S'}`;
}

/** The closed Climate line. Engine kinds: "Temperate 14 °C · Earth-like rain · 23.5° tilt" (+ the
 * latitude span on a flat map); other kinds only have what their stand-in preview reads. */
export function climateSummary(c: ClimateSettings, opts: { engine?: boolean; flat?: boolean } = {}): string {
  const parts = [`${temperatureLabel(c.temperature)} ${fmtNum(Math.round(c.temperature * 10) / 10)} °C`, rainfallLabel(c.rainfall)];
  if (opts.engine) parts.push(`${fmtNum(Math.round(c.tilt * 10) / 10)}° tilt`);
  if (opts.flat) parts.push(`${latitudeText(c.latNorth)} – ${latitudeText(c.latSouth)}`);
  return parts.join(' · ');
}

// ------------------------------------------------------------------------------ people (S6)

/** The New map's People group: what `people.generate` gets after `world.generate`. */
export interface NewMapPeople {
  /** null = automatic from the land and the scale. */
  kingdoms: number | null;
  /** 0..2 (1 = the engine's normal hierarchy). */
  settlements: number;
  /** Languages, 1..6. */
  cultures: number;
  /** Landmarks per 1M km² of land; 0 = none (a world map shows none by default, section 8). */
  landmarks: number;
}

export const NEW_MAP_PEOPLE_DEFAULTS: NewMapPeople = { kingdoms: null, settlements: 1, cultures: 3, landmarks: 0 };

/** The closed People line: "Off", or "5 kingdoms · 3 languages" ("Auto kingdoms · ..."). */
export function peopleSummary(p: NewMapPeople | null): string {
  if (!p) return 'Off';
  const k = p.kingdoms === null ? 'Auto kingdoms' : p.kingdoms === 0 ? 'No kingdoms' : `${p.kingdoms} ${p.kingdoms === 1 ? 'kingdom' : 'kingdoms'}`;
  return `${k} · ${p.cultures} ${p.cultures === 1 ? 'language' : 'languages'}${p.landmarks > 0 ? ' · landmarks' : ''}`;
}

// ------------------------------------------------------------------------------ magic (S8)

/** The New map's Magic group: what `magic.generate` gets after `people.generate` (the seed is the
 * map's own, so it is not part of the group). */
export type NewMapMagic = Omit<MagicSettings, 'seed'>;

export const NEW_MAP_MAGIC_DEFAULTS: NewMapMagic = { ...MAGIC_DEFAULTS };

/** The closed Magic line: "Off", or "Ley lines · few zones · 2 floating isles". */
export { magicSummary };

// ------------------------------------------------------------------------------ city (S12)

/** The New map's city groups: what `city.generate` gets (the seed is the map's own). */
export type NewMapCity = Omit<CitySettings, 'seed'>;

/** A settlement kind's city settings: CITY_DEFAULTS, then the kind's, then the preset's - clamped. */
export function cityOf(kindCity: Partial<NewMapCity>, presetCity?: Partial<NewMapCity>): NewMapCity {
  const { seed: _seed, ...rest } = normalizeCitySettings({ ...CITY_DEFAULTS, ...kindCity, ...presetCity, seed: 0 });
  void _seed;
  return rest;
}

export const PATTERN_LABEL: Record<LandmassPattern, string> = {
  continent: 'Continents',
  archipelago: 'Archipelago',
  pangaea: 'One supercontinent',
  island: 'One island',
  uniform: 'Scattered',
};

export function landSummary(l: LandSettings | null): string {
  if (!l) return 'No land';
  const coast = l.roughness < 0.4 ? 'smooth coast' : l.roughness > 0.65 ? 'ragged coast' : 'rough coast';
  return `${Math.round(l.landPct)}% land · ${PATTERN_LABEL[l.pattern]} · ${coast}`;
}

/** Rough wall-clock for "Create" (landmass + elevation at the canvas size), in seconds; 0 = instant. */
export function createTimeHint(s: NewMapSettings): number {
  const kind = mapKind(s.kind);
  // S12: the city generator - instant to a town, a few seconds for a city or metropolis.
  if (kind.flavour === 'atlas' && s.city) return s.city.size === 'metropolis' ? 10 : s.city.size === 'city' ? 5 : 0;
  if (kind.flavour !== 'atlas' || !s.land) return 0;
  const { width, height } = canvasSize(s);
  const mp = (width * height) / (8192 * 4096);
  // The world engine: plates and relief on one worker (~3-5 s), then the tiles across the pool -
  // about 5-10 s at 8K.
  if (kind.engine) return Math.max(5, Math.round((5 + 5 * mp) / 5) * 5);
  const t =4 + 10 * mp + (s.relief !== 'none' ? 8 * mp : 0);
  return Math.max(3, Math.round(t / 5) * 5);
}

// ------------------------------------------------------------------------------ battle generators (S13)

/** A generated battle map's settings on the New map screen (the seed is the map's own). */
export interface NewMapBattleGen {
  kind: BattleGenKind;
  settings: Omit<BattleSettingsMap[BattleGenKind], 'seed'>;
}

/** A battle generator's settings: its defaults, then the preset's - clamped, without the seed. */
export function battleGenOf(kind: BattleGenKind, preset: Partial<BattleSettingsMap[BattleGenKind]> = {}): NewMapBattleGen {
  const { seed: _seed, ...settings } = normalizeBattleSettings(kind, { ...preset, seed: 0 } as Partial<BattleSettingsMap[BattleGenKind]>);
  void _seed;
  return { kind, settings };
}

/** The grid a generated battle map needs: a building's footprint + street, a ship's hull + water;
 * dungeon / cave / wilderness keep the grid they are given. */
export function battleGenSquares(g: NewMapBattleGen, fallback: [number, number]): [number, number] {
  if (g.kind === 'building' || g.kind === 'ship') return battleMapSquares(g.kind, g.settings as Partial<BattleSettingsMap[BattleGenKind]>);
  return fallback;
}

/** The generator's full settings for a New map: the map's seed (31-bit), and the grid's size for
 * the kinds that fill the canvas. null when the settings carry no generator. */
export function battleGenSettings(s: Pick<NewMapSettings, 'battleGen' | 'seed' | 'squaresX' | 'squaresY'>): BattleSettingsMap[BattleGenKind] | null {
  const g = s.battleGen;
  if (!g) return null;
  const sized = g.kind === 'dungeon' || g.kind === 'cave' || g.kind === 'wilderness';
  return normalizeBattleSettings(g.kind, { ...g.settings, seed: (s.seed >>> 0) & 0x7fffffff, ...(sized ? { widthSq: s.squaresX, heightSq: s.squaresY } : {}) } as Partial<BattleSettingsMap[BattleGenKind]>);
}
