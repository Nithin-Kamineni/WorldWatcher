/** Plan 12 S10 "At the table" - the shared contract (domain shapes) for the minimal world
 * calendar, the weather of the day, the travel planner and the party on the atlas.
 *
 * Pure types only. The logic lives in `utils/worldCalendar.ts`, `utils/weather.ts`,
 * `utils/travel.ts` (and `utils/travelPaces.ts`); storage is `worlds.calendar` and
 * `campaigns.table_state` (JSONB, alembic) served by `api/resources/tableTop.ts`.
 *
 * The calendar is deliberately small - year length, months, weekdays, moons, an era - and shaped
 * so the later Calendar page (and the F5 timeline) EXTEND it: every date is one integer, the
 * absolute day number, so events, timelines and history can key on it without caring how the
 * months are cut. */

/** Absolute day number: day 0 = the 1st day of the first month of `epochYear`. May be negative. */
export type AbsDay = number;

export interface CalendarMonth {
  name: string;
  /** >= 1. */
  days: number;
}

export interface CalendarMoon {
  name: string;
  /** Synodic period in days (> 1, may be fractional, e.g. 29.53). */
  cycleDays: number;
  /** An absolute day on which this moon is full. */
  fullAt: AbsDay;
  /** CSS colour for the phase glyph; optional. */
  colour?: string;
}

export interface WorldCalendar {
  version: 1;
  /** >= 1 month. Year length = the sum of their days. */
  months: CalendarMonth[];
  /** May be empty (no week). */
  weekdays: string[];
  /** Year suffix, e.g. "DR" ("14 Highsun 1492 DR"); '' for none. */
  era: string;
  /** The year that absolute day 0 starts. */
  epochYear: number;
  /** 0-based day of the year of the NORTHERN midwinter solstice. Seasons derive from it. */
  midwinterDay: number;
  moons: CalendarMoon[];
}

export interface WorldDate {
  year: number;
  /** 0-based month index. */
  month: number;
  /** 1-based day of the month. */
  day: number;
  /** 0-based day of the year. */
  dayOfYear: number;
  /** 0-based weekday index, or null when the calendar has no weekdays. */
  weekday: number | null;
}

export type SeasonName = 'winter' | 'spring' | 'summer' | 'autumn';

export interface SeasonInfo {
  season: SeasonName;
  phase: 'early' | 'mid' | 'late';
  /** "Late summer". */
  label: string;
  /** 0 at the local midwinter, 0.5 at the local midsummer, in [0, 1). */
  yearFraction: number;
}

export interface MoonPhaseInfo {
  /** 0 = new, 0.5 = full, in [0, 1). */
  phase: number;
  /** "New moon", "Waxing crescent", "First quarter", "Waxing gibbous", "Full moon", "Waning gibbous",
   * "Last quarter", "Waning crescent". */
  name: string;
  /** Lit fraction of the disc, 0..1. */
  illumination: number;
}

/** What the weather of a place is made from: its climate. From the world engine's climate when the
 * map has one, else guessed from the terrain + latitude, else a preset the DM picked. */
export interface ClimateSample {
  /** Mean daily temperature in the coldest-ish and warmest-ish months of the NORTHERN calendar
   * (January / July), deg C. In the south July is the cold one - the numbers just say so. */
  janC: number;
  julC: number;
  /** Rain in mm per month, January / July. */
  janRainMm: number;
  julRainMm: number;
  /** Degrees, + north. Sets the hemisphere and day length. */
  latitude: number;
  elevationM: number;
  /** A TerrainClass name or a world-engine biome id, for the text ("in the marsh"); null = none. */
  biome: string | null;
  /** On or near the sea (fog, sea breezes, milder swings). */
  coastal: boolean;
  source: 'world' | 'terrain' | 'preset';
  /** Preset id or a short description, shown in the weather popover. */
  label?: string;
}

export type WeatherCondition = 'clear' | 'partly' | 'overcast' | 'fog' | 'drizzle' | 'rain' | 'storm' | 'snow' | 'blizzard' | 'sleet';

export type CompassPoint = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';

export interface DayWeather {
  /** Day's high and night's low, deg C (whole degrees). */
  highC: number;
  lowC: number;
  condition: WeatherCondition;
  /** Where the wind blows FROM. */
  windFrom: CompassPoint;
  windKph: number;
  windLabel: 'calm' | 'light' | 'moderate' | 'strong' | 'gale';
  /** "24°C, light rain from the west". */
  summary: string;
  /** Short look at tomorrow: "clearing tomorrow", "rain tomorrow", "much the same tomorrow". */
  tomorrow: string;
  /** 5e consequences worth reminding the DM of (heavy precipitation: disadvantage on Perception;
   * extreme cold: CON saves; strong wind: ranged attacks...). May be empty. */
  effects: string[];
}

// ---------------------------------------------------------------------------------------------
// Travel

export type TravelPace = 'slow' | 'normal' | 'fast' | 'mounted' | 'boat' | 'airship';

/** The terrain classes of the server's terrain grid (`GET /atlas/projects/{id}/terrain`), by
 * their byte value. Order is the wire format - append only. */
export const TERRAIN_CLASSES = ['sea', 'fresh', 'plains', 'forest', 'hills', 'mountains', 'marsh', 'desert', 'jungle', 'snow', 'steppe', 'land'] as const;
export type TerrainClass = (typeof TERRAIN_CLASSES)[number] | 'road';

/** The terrain grid as the client uses it (decoded from the endpoint's DTO). */
export interface TerrainGrid {
  projectId: string;
  /** Cells across / down. */
  width: number;
  height: number;
  /** Image px per cell (square cells). */
  cellPx: number;
  /** width*height bytes, index into TERRAIN_CLASSES. */
  classes: Uint8Array;
  /** width*height bytes, elevation 0..255 scaled to `peakM` (0 on sea / no elevation layer). */
  elevation: Uint8Array;
  peakM: number;
  /** Road polylines, flat image px [x0, y0, x1, y1, ...]. */
  roads: number[][];
  /** Settlement points (generated settlement pins), image px, for "distance from towns" (RR27). */
  towns: Array<{ x: number; y: number; tier: number }>;
  /** Km per image px; null when the map has no real scale (then km are nominal). */
  kmPerPx: number | null;
  /** Latitude of the top and bottom rows (deg, + north), or null when unknown. */
  latTop: number | null;
  latBottom: number | null;
  /** World engine mean temperature / rainfall settings when the map has a world, else null. */
  world: { temperature: number; rainfall: number } | null;
}

export interface TravelDay {
  /** 1-based. */
  index: number;
  /** Where the day starts and ends on the route, image px. */
  from: { x: number; y: number };
  to: { x: number; y: number };
  km: number;
  /** Share of this day's distance per terrain (the 'road' class wins over what it crosses). */
  mix: Array<{ terrain: TerrainClass; share: number }>;
  /** "Road, open farmland" - the day's one-line description. */
  text: string;
  /** 0..1 chance of an encounter this day (terrain danger + distance from roads and towns, RR27). */
  danger: number;
  /** The day's encounter check (seeded): true = something happens. */
  encounter: boolean;
  /** `env:` tags of the day's main terrain, for the random-table match ("env:forest"). */
  env: string[];
}

export interface TravelPlan {
  pace: TravelPace;
  km: number;
  /** Whole days (ceil of the float). */
  days: number;
  /** Over the whole route. */
  mix: Array<{ terrain: TerrainClass; share: number }>;
  dayList: TravelDay[];
  /** Why the plan is impossible or odd ("A boat can't cross land", "No scale - km are nominal"). */
  warnings: string[];
  /** Encounter checks that came up true. */
  encounterCount: number;
  seed: number;
}

// ---------------------------------------------------------------------------------------------
// Per-campaign table state (`campaigns.table_state`)

export interface PartyState {
  /** The atlas map (map project) the party token is on. */
  projectId: string;
  x: number;
  y: number;
  /** Where they have been on that map, flat image px [x0, y0, ...] (ends at x, y). */
  trail: number[];
  /** How many trail POINTS the editor has already revealed on the map's Unexplored layer (R8):
   * the editor reveals the rest the next time the map is opened, then moves this on. */
  revealedPoints: number;
  /** Climate at the party's position (refreshed when the party moves). */
  climate: ClimateSample | null;
}

export interface Journey {
  projectId: string;
  /** The planned route, flat image px; starts where the party was. */
  route: number[];
  pace: TravelPace;
  /** Absolute day the journey started (day 1 of the journey = startDay). */
  startDay: AbsDay;
  /** The plan frozen at "Set out" (its dayList drives where the party is each day). */
  plan: TravelPlan;
  /** Encounter results rolled so far, by day index. */
  rolls: Record<number, string>;
  /** Names of the start and end, for the header ("Saltmere -> Corwick"); optional. */
  fromName?: string;
  toName?: string;
}

export interface TableState {
  version: 1;
  /** In-game minutes since absolute day 0, 00:00 (so the date = floor(minute / 1440)). */
  minute: number;
  party: PartyState | null;
  journey: Journey | null;
  /** The climate the weather uses when there is no party with a climate. */
  homeClimate: ClimateSample | null;
  /** Varies the weather between campaigns sharing a world. */
  weatherSeed: number;
  /** A planned (not yet started) route, kept so the Atlas page's planner survives a reload. */
  draftRoute: { projectId: string; route: number[]; pace: TravelPace } | null;
}
