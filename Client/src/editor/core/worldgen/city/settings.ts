/** Plan 12 S12: the city generator's settings - clamped, so a hand-written or older record can never
 * reach the generator out of range - and the plain words the dialog / New map screen show. */
import { CITY_DEFENCES, CITY_LAYOUTS, CITY_SITES, CITY_SIZES, OPTIONAL_DISTRICTS, type CityDefences, type CityLayout, type CitySettings, type CitySite, type CitySize, type DistrictKind } from './types';

export const CITY_DEFAULTS: Omit<CitySettings, 'seed'> = {
  size: 'town',
  site: 'river',
  defences: 'walls',
  gates: 0,
  layout: 'organic',
  districts: ['temple', 'craft', 'slums', 'outside'],
  density: 0.6,
  landmarks: 2,
  topTier: 4,
  labels: true,
  name: '',
};

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const pick = <T extends string>(v: unknown, list: readonly T[], d: T): T => ((list as readonly string[]).includes(v as string) ? (v as T) : d);

export function normalizeCitySettings(p: Partial<CitySettings> | null | undefined): CitySettings {
  const s = p ?? {};
  const d = CITY_DEFAULTS;
  const districts = Array.isArray(s.districts) ? (OPTIONAL_DISTRICTS as readonly string[]).filter((k) => (s.districts as unknown[]).includes(k)) : [...d.districts];
  const tier = Math.round(clamp(num(s.topTier, d.topTier), 3, 5)) as 3 | 4 | 5;
  return {
    seed: (Math.floor(num(s.seed, 1)) >>> 0) as number,
    size: pick<CitySize>(s.size, CITY_SIZES, d.size),
    site: pick<CitySite>(s.site, CITY_SITES, d.site),
    defences: pick<CityDefences>(s.defences, CITY_DEFENCES, d.defences),
    gates: Math.round(clamp(num(s.gates, d.gates), 0, 8)),
    layout: pick<CityLayout>(s.layout, CITY_LAYOUTS, d.layout),
    districts: districts as DistrictKind[],
    density: clamp(num(s.density, d.density), 0, 1),
    landmarks: Math.round(clamp(num(s.landmarks, d.landmarks), 0, 3)),
    topTier: tier,
    labels: typeof s.labels === 'boolean' ? s.labels : d.labels,
    name: typeof s.name === 'string' ? s.name.slice(0, 80) : d.name,
  };
}

export const SIZE_LABELS: Record<CitySize, string> = { hamlet: 'Hamlet', village: 'Village', town: 'Town', city: 'City', metropolis: 'Metropolis' };
/** Roughly how many buildings each size aims for (the background page: hamlet 20 .. 10,000+). */
export const SIZE_BUILDINGS: Record<CitySize, number> = { hamlet: 20, village: 90, town: 600, city: 3000, metropolis: 10000 };
/** The built-up radius each size aims for, metres (clamped to the canvas by the generator). */
export const SIZE_RADIUS_M: Record<CitySize, number> = { hamlet: 70, village: 160, town: 380, city: 850, metropolis: 1700 };
export const SITE_LABELS: Record<CitySite, string> = { plain: 'Open ground', river: 'River through', coast: 'Coast or harbour', lake: 'Lakeside', crossroads: 'Crossroads', hilltop: 'Hilltop', cliffside: 'Cliffside' };
export const DEFENCE_LABELS: Record<CityDefences, string> = { none: 'None', palisade: 'Palisade', walls: 'Stone walls', citadel: 'Walls and a citadel' };
export const LAYOUT_LABELS: Record<CityLayout, string> = { organic: 'Organic (old town)', grid: 'Planned grid', radial: 'Radial (around a keep)', terraced: 'Terraced' };
export const DISTRICT_LABELS: Record<DistrictKind, string> = {
  market: 'Market',
  temple: 'Temple',
  noble: 'Noble',
  docks: 'Docks',
  craft: 'Craft',
  slums: 'Slums',
  residential: 'Residential',
  castle: 'Castle',
  outside: 'Outside the walls',
};
export const LANDMARK_AMOUNT_WORDS = ['None', 'A few', 'Some', 'Many'] as const;

export function densityLabel(v: number): string {
  return v < 0.25 ? 'Sparse, with gardens' : v < 0.55 ? 'Roomy' : v < 0.8 ? 'Close-set' : 'Packed';
}

/** The closed group line: "Town · River through · Stone walls · Organic". */
export function citySummary(s: Omit<CitySettings, 'seed'>): string {
  return [SIZE_LABELS[s.size], SITE_LABELS[s.site], DEFENCE_LABELS[s.defences], LAYOUT_LABELS[s.layout].replace(/ \(.*\)$/, '')].join(' · ');
}

/** The size a settlement of this population is (the town card's numbers). */
export function sizeForPopulation(pop: number): CitySize {
  return pop < 150 ? 'hamlet' : pop < 1000 ? 'village' : pop < 8000 ? 'town' : pop < 40000 ? 'city' : 'metropolis';
}
