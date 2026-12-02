/** Plan 12 S2: `doc.worldgen` - what the world engine made, kept with the map.
 *
 * NOT the 200k cells: the engine is a pure function of (settings, projection, cells, canvas), so a
 * later stage, a query or a regenerate rebuilds them in a worker in a second or two. What is kept
 * is what a person (or the chat, or S3-S7) reads without rerunning anything: the settings, the
 * summary, the plates, volcanoes and ore deposits, the rock shares, and how heights map to metres.
 * A few kB to a few tens of kB. Edited with `writeDoc(['worldgen'])` inside the generation's
 * history group, so the whole generation is one undo step. Omitted on maps it never ran on. */
import { ACTIVITY_LIST, ORES, ROCK_TYPES, VOLCANO_KINDS, VOLCANO_SETTINGS } from './featureLists';
import type { Deposit, RockType, Volcano } from './features';
import { normalizeWaterRecord, type WaterRecordData } from './waterRecord';
import { normalizeClimateRecord, type ClimateRecordData } from './climateRecord';
import { normalizeWorldSettings, type WorldProjection, type WorldSettings } from './settings';

export const WORLDGEN_VERSION = 1;

export type WorldStageId = 'plates' | 'relief' | 'climate' | 'water' | 'biomes' | 'raster' | 'paint' | 'rivers';

export const WORLD_STAGE_IDS: readonly WorldStageId[] = ['plates', 'relief', 'climate', 'water', 'biomes', 'raster', 'paint', 'rivers'];

export const WORLD_STAGE_LABELS: Record<WorldStageId, string> = {
  plates: 'Plates and crust',
  relief: 'Mountains, volcanoes, rock and ores',
  climate: 'Seasons, winds, currents and rain',
  water: 'Rivers, lakes and erosion',
  biomes: 'Biomes, forests and soil',
  raster: 'Writing land and height',
  paint: 'Painting biomes',
  rivers: 'Laying rivers',
};

export interface WorldPlateInfo {
  id: number;
  kind: 'continental' | 'oceanic';
  /** Share of the surface, %. */
  areaPct: number;
  /** Relative speed 0..1. */
  speed: number;
}

export interface WorldSummary {
  /** Land share actually written, % of the surface. */
  landPct: number;
  /** Major landmasses (each >= 4 % of all land) and their shares of the surface, largest first (%). */
  continents: number;
  massesPct: number[];
  islands: number;
  /** The highest point, metres above the sea. */
  highestM: number;
  /** km² of the largest landmass, when the map has real units. */
  largestKm2?: number;
}

export interface WorldgenRecord {
  version: number;
  settings: WorldSettings;
  projection: WorldProjection;
  /** Cells the engine ran on. */
  cells: number;
  /** Canvas the image px below are on. */
  canvas: { width: number; height: number };
  summary: WorldSummary;
  /** Elevation byte 255 = this many metres above the sea; 0 = sea level. Linear. */
  elevationPeakM: number;
  plates: WorldPlateInfo[];
  volcanoes: Volcano[];
  deposits: Deposit[];
  /** Share of land by rock type. */
  rocks: Partial<Record<RockType, number>>;
  /** S3: rivers, lakes, falls, deltas, wetlands and karst (waterRecord.ts). Absent on worlds made
   * before S3. */
  water?: WaterRecordData;
  /** S4: climate, biomes, ice, tides and soil (climateRecord.ts). Absent on worlds made before S4. */
  climate?: ClimateRecordData;
  /** Stage timings of the last run (ms). */
  stages: Array<{ id: WorldStageId; ms: number }>;
  /** ISO time of the last run. */
  generatedAt: string;
}

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = <T extends string>(v: unknown, list: readonly T[], d: T): T => (typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : d);

/** Read a stored record, or null when there is none / it is not one. Lists are filtered, not
 * trusted: an entry with an unknown kind is dropped. */
export function normalizeWorldgen(raw: unknown): WorldgenRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!r.settings || typeof r.settings !== 'object') return null;
  const arr = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
  const summary = (r.summary ?? {}) as Record<string, unknown>;
  const canvas = (r.canvas ?? {}) as Record<string, unknown>;
  return {
    version: num(r.version, WORLDGEN_VERSION),
    settings: normalizeWorldSettings(r.settings as Partial<WorldSettings>),
    projection: r.projection === 'flat' ? 'flat' : 'sphere',
    cells: num(r.cells),
    canvas: { width: num(canvas.width), height: num(canvas.height) },
    summary: {
      landPct: num(summary.landPct),
      continents: num(summary.continents),
      massesPct: Array.isArray(summary.massesPct) ? summary.massesPct.filter((x): x is number => typeof x === 'number') : [],
      islands: num(summary.islands),
      highestM: num(summary.highestM),
      ...(typeof summary.largestKm2 === 'number' ? { largestKm2: summary.largestKm2 } : {}),
    },
    elevationPeakM: num(r.elevationPeakM, 1),
    plates: arr(r.plates).map((p) => ({ id: num(p.id), kind: p.kind === 'continental' ? 'continental' : 'oceanic', areaPct: num(p.areaPct), speed: num(p.speed) })),
    volcanoes: arr(r.volcanoes)
      .filter((v) => typeof v.id === 'string')
      .map((v) => ({
        id: v.id as string,
        x: num(v.x),
        y: num(v.y),
        ...(typeof v.lon === 'number' ? { lon: v.lon } : {}),
        ...(typeof v.lat === 'number' ? { lat: v.lat } : {}),
        kind: str(v.kind, VOLCANO_KINDS, 'stratovolcano'),
        setting: str(v.setting, VOLCANO_SETTINGS, 'arc'),
        activity: str(v.activity, ACTIVITY_LIST, 'extinct'),
        hotSprings: !!v.hotSprings,
        ...(typeof v.age === 'number' ? { age: v.age } : {}),
      })),
    deposits: arr(r.deposits)
      .filter((d) => typeof d.id === 'string' && (ORES as readonly string[]).includes(d.ore as string))
      .map((d) => ({
        id: d.id as string,
        x: num(d.x),
        y: num(d.y),
        ore: d.ore as Deposit['ore'],
        richness: Math.min(3, Math.max(1, Math.round(num(d.richness, 1)))),
        rock: str(d.rock, ROCK_TYPES, 'sedimentary'),
        ...(d.deep ? { deep: true } : {}),
      })),
    rocks: Object.fromEntries(Object.entries((r.rocks ?? {}) as Record<string, unknown>).filter(([k, v]) => (ROCK_TYPES as readonly string[]).includes(k) && typeof v === 'number')) as Partial<Record<RockType, number>>,
    stages: arr(r.stages)
      .filter((s) => (WORLD_STAGE_IDS as readonly unknown[]).includes(s.id))
      .map((s) => ({ id: s.id as WorldStageId, ms: num(s.ms) })),
    ...(normalizeWaterRecord(r.water) ? { water: normalizeWaterRecord(r.water) } : {}),
    ...(normalizeClimateRecord(r.climate) ? { climate: normalizeClimateRecord(r.climate)! } : {}),
    generatedAt: typeof r.generatedAt === 'string' ? r.generatedAt : '',
  };
}
