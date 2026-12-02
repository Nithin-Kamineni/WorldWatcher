/** Plan 12 S6: the people stage's settings - defaults, clamping, and the "auto" rules (how many
 * kingdoms a map of this land and scale holds, which landmark tier its scale shows). Pure. */
import { bestRung } from '../../atlas/scaleLadder';
import { cosT } from '../../props/math';
import { LANDMARK_KINDS, type LandmarkKind, type LandmarkTier, type PeopleInput, type PeopleSettings } from './types';

export const PEOPLE_DEFAULTS: Omit<PeopleSettings, 'seed'> = {
  kingdoms: null,
  provinces: 4,
  followRidges: true,
  followRivers: true,
  settlements: 1,
  cultures: 3,
  roads: true,
  seaLanes: true,
  strongholds: true,
  // section 8: a world map shows no landmarks unless asked
  landmarks: 0,
  landmarkTier: 2,
  landmarkKinds: [...LANDMARK_KINDS],
  labels: true,
  factions: true,
  religions: 3,
  trade: true,
  lairs: 1,
  ruins: 1,
  heraldry: true,
};

export const PEOPLE_LIMITS = {
  kingdoms: [0, 24],
  provinces: [0, 12],
  settlements: [0, 2],
  cultures: [1, 6],
  landmarks: [0, 50],
  religions: [0, 6],
  lairs: [0, 3],
  ruins: [0, 3],
} as const;

const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const clampN = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);

export function normalizeLandmarkKinds(v: unknown): LandmarkKind[] {
  if (!Array.isArray(v)) return [...LANDMARK_KINDS];
  const set = new Set(v.filter((k): k is LandmarkKind => typeof k === 'string' && (LANDMARK_KINDS as readonly string[]).includes(k)));
  return LANDMARK_KINDS.filter((k) => set.has(k));
}

export function normalizePeopleSettings(p: Partial<PeopleSettings> | null | undefined): PeopleSettings {
  const s = (p ?? {}) as Partial<Record<keyof PeopleSettings, unknown>>;
  const d = PEOPLE_DEFAULTS;
  const L = PEOPLE_LIMITS;
  const kingdoms = s.kingdoms === null || s.kingdoms === undefined || typeof s.kingdoms !== 'number' || !Number.isFinite(s.kingdoms) ? null : Math.round(clampN(s.kingdoms, L.kingdoms[0], L.kingdoms[1]));
  const tier = Math.round(clampN(num(s.landmarkTier, d.landmarkTier), 1, 5)) as LandmarkTier;
  return {
    seed: Math.round(num(s.seed, 1)) | 0,
    kingdoms,
    provinces: Math.round(clampN(num(s.provinces, d.provinces), L.provinces[0], L.provinces[1])),
    followRidges: bool(s.followRidges, d.followRidges),
    followRivers: bool(s.followRivers, d.followRivers),
    settlements: clampN(num(s.settlements, d.settlements), L.settlements[0], L.settlements[1]),
    cultures: Math.round(clampN(num(s.cultures, d.cultures), L.cultures[0], L.cultures[1])),
    roads: bool(s.roads, d.roads),
    seaLanes: bool(s.seaLanes, d.seaLanes),
    strongholds: bool(s.strongholds, d.strongholds),
    landmarks: clampN(num(s.landmarks, d.landmarks), L.landmarks[0], L.landmarks[1]),
    landmarkTier: tier,
    landmarkKinds: s.landmarkKinds === undefined ? [...d.landmarkKinds] : normalizeLandmarkKinds(s.landmarkKinds),
    labels: bool(s.labels, d.labels),
    factions: bool(s.factions, d.factions),
    religions: Math.round(clampN(num(s.religions, d.religions), L.religions[0], L.religions[1])),
    trade: bool(s.trade, d.trade),
    lairs: clampN(num(s.lairs, d.lairs), L.lairs[0], L.lairs[1]),
    ruins: clampN(num(s.ruins, d.ruins), L.ruins[0], L.ruins[1]),
    heraldry: bool(s.heraldry, d.heraldry),
  };
}

/** Map width in km, null when the map has no units. */
export function mapWidthKm(input: PeopleInput): number | null {
  return input.kmPerPx && input.kmPerPx > 0 ? input.kmPerPx * input.canvas.width : null;
}

/** Land cells (land === 1) inside the optional area are counted by the caller; this is the plain
 * land: km² when the map has km (cos-latitude on globes), else null. Also the land share. */
export function landStatsOf(input: PeopleInput): { cells: number; share: number; km2: number | null } {
  const { w, h } = input;
  const k = input.kmPerPx && input.kmPerPx > 0 ? input.kmPerPx : null;
  const sx = input.canvas.width / w;
  const sy = input.canvas.height / h;
  let cells = 0;
  let km2 = 0;
  for (let y = 0; y < h; y++) {
    const c = input.projection === 'sphere' ? Math.max(0, cosT((input.lat[y] ?? 0) / 360)) : 1;
    let row = 0;
    for (let x = 0; x < w; x++) if (input.land[y * w + x] === 1) row++;
    cells += row;
    if (k) km2 += row * sx * k * sy * k * c;
  }
  return { cells, share: cells / Math.max(1, w * h), km2: k ? km2 : null };
}

/** Auto kingdom count: about one per 1.5M km² of land (1..24); maps without km by land share. */
export function autoKingdoms(input: PeopleInput): number {
  const st = landStatsOf(input);
  if (st.cells === 0) return 0;
  if (st.km2 !== null) return Math.max(1, Math.min(24, Math.round(st.km2 / 1_500_000)));
  return Math.max(1, Math.min(12, Math.round(st.share * 20)));
}

const TIER_OF_RUNG: Record<string, LandmarkTier> = { world: 1, continent: 2, kingdom: 3, province: 4, city: 5, town: 5 };

/** The finest landmark tier a map of this width shows (world 1 .. city 5); 3 without units. */
export function tierForScale(widthKm: number | null): LandmarkTier {
  if (widthKm === null || !(widthKm > 0)) return 3;
  return TIER_OF_RUNG[bestRung(widthKm).id] ?? 3;
}
