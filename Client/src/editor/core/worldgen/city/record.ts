/** Plan 12 S12: `doc.city` - what the city generator made, keyed by DOCUMENT ids (the geometry lives
 * in the paths / shapes / regions / labels / pins it wrote; this is the facts behind them: what each
 * building is for, which district it is in, why each point of interest is where it is). GM content -
 * the player filter drops it whole (a thieves' den is not something players get from the map).
 * Written with `editor.patch(['city'])` inside the "Generate city" step. Never throws; junk dropped. */
import { normalizeCitySettings } from './settings';
import { BUILDING_USES, DISTRICT_KINDS, LANDMARK_KINDS, type BuildingUse, type CitySettings, type DistrictKind, type LandmarkKind } from './types';

export const CITY_VERSION = 1;

export interface CityDistrictEntry {
  regionId: string;
  labelId?: string;
  name: string;
  kind: DistrictKind;
}

export interface CityBuildingEntry {
  use: BuildingUse;
  /** Index into `districts`. */
  district: number;
  storeys: number;
}

export interface CityLandmarkEntry {
  pinId: string;
  labelId?: string;
  /** The building shape it is in. */
  shapeId: string;
  name: string;
  kind: LandmarkKind;
  district: number;
  why: string;
}

export interface CityRecord {
  version: number;
  settings: CitySettings;
  generatedAt: string;
  name: string;
  /** Metres per image px the city was laid out at (the battle-map interiors' scale). */
  mPerPx: number;
  centre: { x: number; y: number };
  districts: CityDistrictEntry[];
  /** Keyed by building SHAPE id. */
  buildings: Record<string, CityBuildingEntry>;
  landmarks: CityLandmarkEntry[];
  stats: { buildings: number; population: number; areaHa: number; streets: number };
}

const str = (v: unknown): v is string => typeof v === 'string';
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function normalizeCityRecord(raw: unknown): CityRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<CityRecord>;
  if (!Array.isArray(r.districts) || !r.buildings || typeof r.buildings !== 'object') return null;
  const districts: CityDistrictEntry[] = r.districts
    .filter((d): d is CityDistrictEntry => !!d && str(d.regionId) && str(d.name) && (DISTRICT_KINDS as readonly string[]).includes(d.kind))
    .map((d) => ({ regionId: d.regionId, ...(str(d.labelId) ? { labelId: d.labelId } : {}), name: d.name, kind: d.kind }));
  const buildings: Record<string, CityBuildingEntry> = {};
  for (const [id, b] of Object.entries(r.buildings as Record<string, unknown>)) {
    const e = b as Partial<CityBuildingEntry>;
    if (!e || !(BUILDING_USES as readonly string[]).includes(e.use as string)) continue;
    buildings[id] = { use: e.use as BuildingUse, district: num(e.district) ? e.district : 0, storeys: num(e.storeys) ? e.storeys : 1 };
  }
  const landmarks: CityLandmarkEntry[] = (Array.isArray(r.landmarks) ? r.landmarks : [])
    .filter((l): l is CityLandmarkEntry => !!l && str(l.pinId) && str(l.shapeId) && str(l.name) && (LANDMARK_KINDS as readonly string[]).includes(l.kind))
    .map((l) => ({ pinId: l.pinId, ...(str(l.labelId) ? { labelId: l.labelId } : {}), shapeId: l.shapeId, name: l.name, kind: l.kind as LandmarkKind, district: num(l.district) ? l.district : 0, why: str(l.why) ? l.why : '' }));
  const st = (r.stats ?? {}) as Partial<CityRecord['stats']>;
  return {
    version: num(r.version) ? r.version : CITY_VERSION,
    settings: normalizeCitySettings(r.settings),
    generatedAt: str(r.generatedAt) ? r.generatedAt : '',
    name: str(r.name) ? r.name : '',
    mPerPx: num(r.mPerPx) && r.mPerPx > 0 ? r.mPerPx : 0.5,
    centre: r.centre && num(r.centre.x) && num(r.centre.y) ? { x: r.centre.x, y: r.centre.y } : { x: 0, y: 0 },
    districts,
    buildings,
    landmarks,
    stats: { buildings: num(st.buildings) ? st.buildings : Object.keys(buildings).length, population: num(st.population) ? st.population : 0, areaHa: num(st.areaHa) ? st.areaHa : 0, streets: num(st.streets) ? st.streets : 0 },
  };
}

/** "Thornwick · 640 buildings · ~3,800 people · 7 districts". */
export function cityRecordSummary(rec: CityRecord): string {
  const n = (v: number) => v.toLocaleString('en-GB');
  return `${rec.name ? `${rec.name} · ` : ''}${n(rec.stats.buildings)} buildings · ~${n(rec.stats.population)} people · ${rec.districts.length} district${rec.districts.length === 1 ? '' : 's'}`;
}

export const LANDMARK_LABELS: Record<LandmarkKind, string> = {
  inn: 'Inn',
  tavern: 'Tavern',
  shrine: 'Shrine',
  temple: 'Temple',
  guildhall: 'Guild hall',
  smithy: 'Smithy',
  fence: "Fence's shop",
  'thieves-den': "Thieves' den",
  'haunted-house': 'Haunted house',
  alchemist: 'Alchemist',
  bathhouse: 'Bathhouse',
  stables: 'Stables',
  library: 'Library',
  barracks: 'Barracks',
  manor: 'Manor',
  warehouse: 'Warehouse',
  lighthouse: 'Lighthouse',
  graveyard: 'Graveyard',
};

export const USE_LABELS: Record<BuildingUse, string> = {
  house: 'House',
  shop: 'Shop',
  inn: 'Inn',
  temple: 'Temple',
  hall: 'Hall',
  warehouse: 'Warehouse',
  keep: 'Keep',
  tower: 'Tower',
  manor: 'Manor',
  farm: 'Farmhouse',
  stall: 'Market stall',
};
