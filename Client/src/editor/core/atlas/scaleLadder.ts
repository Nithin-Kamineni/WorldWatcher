/** The scale ladder (Plan 12 S5, background page section 6): what size each kind of map usually
 * is, how well a box fits a kind, and which of the three child modes a zoom factor means.
 *
 * Sizes are km ACROSS the long edge. The ranges are the mockup's bars; `recommendedKm` is where
 * the "I'm making a..." chip puts the box. A child is made one of three ways, from how much finer
 * it is than its parent (parent km per px / child km per px):
 *
 *   resample  <= 8x   the parent's land, height, water, paint and borders are resampled, then
 *                     detail too fine for the parent is added (coast wiggles, hills);
 *   refine    <= 64x  the parent's coast, rivers and borders become guides; everything smaller is
 *                     generated (rivers are laid again at the child's scale, with their names);
 *   context   > 64x   the child is a dot on the parent: only the setting comes down (coast and the
 *                     way it faces, river and its flow, height and slope, biome, climate, kingdom).
 *
 * Pure. `scaleLadder.test.ts`. */

export type RungId = 'world' | 'continent' | 'kingdom' | 'province' | 'city' | 'town';
export type ChildMode = 'resample' | 'refine' | 'context';

export interface Rung {
  id: RungId;
  label: string;
  /** Long edge, km. */
  minKm: number;
  maxKm: number;
  recommendedKm: number;
  /** Child canvas long edge, px (towns are 4K). */
  longEdgePx: number;
  /** What reads at this scale, for the card. */
  readable: string;
  /** Child maps keep the parent's look down to province level (decided 2026-12-02). */
  keepsLook: boolean;
}

export const LADDER: readonly Rung[] = [
  { id: 'world', label: 'World', minKm: 20000, maxKm: 60000, recommendedKm: 40000, longEdgePx: 8192, readable: 'Continents, oceans and the great ranges', keepsLook: true },
  { id: 'continent', label: 'Continent', minKm: 2500, maxKm: 8000, recommendedKm: 5000, longEdgePx: 8192, readable: 'Kingdoms, big rivers, cities as dots', keepsLook: true },
  { id: 'kingdom', label: 'Kingdom', minKm: 400, maxKm: 1500, recommendedKm: 900, longEdgePx: 8192, readable: 'Towns, roads, forests and hills', keepsLook: true },
  { id: 'province', label: 'Province', minKm: 80, maxKm: 400, recommendedKm: 200, longEdgePx: 8192, readable: 'Villages, streams, farmland and keeps', keepsLook: true },
  { id: 'city', label: 'City', minKm: 2, maxKm: 8, recommendedKm: 4, longEdgePx: 8192, readable: 'Streets, walls, districts and docks', keepsLook: false },
  { id: 'town', label: 'Town', minKm: 0.3, maxKm: 2, recommendedKm: 1, longEdgePx: 4096, readable: 'Every building and lane', keepsLook: false },
];

export const rung = (id: RungId): Rung => LADDER.find((r) => r.id === id)!;

/** The rungs a child of a map of `parentKm` across can be: strictly smaller ones. */
export function childRungs(parentLongKm: number | null): Rung[] {
  return LADDER.filter((r) => r.id !== 'world' && (parentLongKm === null || r.minKm < parentLongKm));
}

export type FitVerdict = 'good' | 'big' | 'small' | 'farBig' | 'farSmall';

export interface Fit {
  verdict: FitVerdict;
  /** 0..1 position of `km` on the rung's bar, log scale, clamped (for the fit bar's marker). */
  position: number;
  text: string;
}

const FIT_TEXT: Record<FitVerdict, string> = { good: 'Good fit', big: 'Too big', small: 'Too small', farBig: 'Far too big', farSmall: 'Far too small' };

/** How well a box `km` across (long edge) fits a rung. Within a factor of 2 outside the range is
 * "too", beyond it "far too". The bar spans the range widened by 4x each way (log). */
export function fitFor(r: Rung, km: number): Fit {
  let verdict: FitVerdict = 'good';
  if (km > r.maxKm) verdict = km > r.maxKm * 2 ? 'farBig' : 'big';
  else if (km < r.minKm) verdict = km < r.minKm / 2 ? 'farSmall' : 'small';
  const lo = Math.log(r.minKm / 4);
  const hi = Math.log(r.maxKm * 4);
  const position = Math.max(0, Math.min(1, (Math.log(Math.max(1e-6, km)) - lo) / (hi - lo)));
  return { verdict, position, text: FIT_TEXT[verdict] };
}

/** The rung a box of `km` across best matches (closest in log distance to its range). */
export function bestRung(km: number): Rung {
  let best = LADDER[0];
  let bestD = Infinity;
  for (const r of LADDER) {
    const d = km < r.minKm ? Math.log(r.minKm / km) : km > r.maxKm ? Math.log(km / r.maxKm) : 0;
    if (d < bestD) {
      bestD = d;
      best = r;
    }
  }
  return best;
}

export const RESAMPLE_MAX_ZOOM = 8;
export const REFINE_MAX_ZOOM = 64;

/** The mode for a zoom factor. With a `kind`, only cities and towns are ever made From context:
 * a kingdom or province is big enough to follow the parent's coasts and rivers however fine it is
 * (a kingdom of a small 4K world can be ~90x), so it caps at Refine. */
export function modeForZoom(zoom: number, kind?: RungId): ChildMode {
  if (zoom <= RESAMPLE_MAX_ZOOM) return 'resample';
  if (zoom <= REFINE_MAX_ZOOM) return 'refine';
  if (kind && kind !== 'city' && kind !== 'town') return 'refine';
  return 'context';
}

export const MODE_LABEL: Record<ChildMode, string> = { resample: 'Resample and add detail', refine: 'Refine', context: 'From context' };

/** The card's one-line, plain-words promise of what the new map takes from `parentName`. */
export function modeSentence(mode: ChildMode, parentName: string): string {
  if (mode === 'resample') return `Follows ${parentName}. Land, water and borders are copied and get finer detail; nothing moves.`;
  if (mode === 'refine') return `Follows ${parentName}. Its coasts, rivers and borders are guides; everything smaller is made here, and rivers keep their names.`;
  return `${parentName} shows this as a dot, so only the setting comes from it: coast, river, height, climate and kingdom. The site is made to match.`;
}

/** The "Too big for a kingdom" explanation for a bad fit, or null on a good one. */
export function fitAdvice(r: Rung, km: number, kmPerPx: number): string | null {
  const f = fitFor(r, km);
  if (f.verdict === 'good') return null;
  const res = kmPerPx >= 1 ? `${kmPerPx.toFixed(kmPerPx >= 10 ? 0 : 1)} km per pixel` : `${Math.round(kmPerPx * 1000)} m per pixel`;
  const article = /^[aeiou]/i.test(r.label) ? 'an' : 'a';
  if (f.verdict === 'big' || f.verdict === 'farBig') return `Too big for ${article} ${r.label.toLowerCase()}: at this size it would be ${res}. Draw it smaller, or make the map in between first.`;
  return `Small for ${article} ${r.label.toLowerCase()}: a ${r.label.toLowerCase()} is usually ${formatKm(r.minKm)}–${formatKm(r.maxKm)} across.`;
}

/** "6,560 km", "820 m". */
export function formatKm(km: number): string {
  if (km >= 10) return `${Math.round(km).toLocaleString('en-US')} km`;
  if (km >= 1) return `${km.toFixed(1)} km`;
  return `${Math.round(km * 1000).toLocaleString('en-US')} m`;
}

/** "0.80 km/px", "49 m/px", "24 cm/px". */
export function formatKmPerPx(k: number): string {
  if (k >= 1) return `${k.toFixed(k >= 10 ? 0 : 2)} km per px`;
  if (k >= 0.001) return `${(k * 1000).toFixed(k >= 0.01 ? 0 : 1)} m per px`;
  return `${(k * 100000).toFixed(0)} cm per px`;
}
