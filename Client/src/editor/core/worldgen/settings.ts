/** Plan 12 S2 (NM3): the world engine's settings - what the New map screen, the Ctrl+G wizard, the
 * automation command `world.generate` and `doc.worldgen` all carry. Pure data, no React, no DOM.
 *
 * Every value is clamped by `normalizeWorldSettings`, so a hand-written or older record can never
 * reach the generator out of range. The same settings + seed always make the same world. */

export type WorldProjection = 'sphere' | 'flat';

export interface WorldSettings {
  /** uint32. */
  seed: number;
  /** 5..95: share of the SURFACE that is land, hit exactly (the sea level is solved for it). */
  landPct: number;
  /** 1..12 major landmasses (continents grown from cratons). */
  continents: number;
  /** 0..1: all about equal .. one giant plus small ones. */
  sizeSpread: number;
  /** 0..1: none .. many small islands (micro-continents near coasts; arcs and hotspots add more). */
  islands: number;
  /** 4..24 tectonic plates. */
  plates: number;
  /** 0..1: none .. active (hotspot chains, arc and rift volcanoes). */
  volcanism: number;
  /** 0..1: low worn ranges .. towering young ones. */
  mountains: number;
  /** 0..1: smooth coasts .. fjords and peninsulas. */
  roughness: number;
  /** Plan 12 S3, 0..1: few big rivers .. many (the flow a river starts at). */
  rivers: number;
  /** Plan 12 S3, 0..1: none .. many lakes (how shallow a basin may be and still hold one). */
  lakes: number;
  /** Plan 12 S3, 0..1: young and sharp .. old and worn (rivers carve valleys, ranges round off). */
  erosion: number;
}

export const WORLD_DEFAULTS: Omit<WorldSettings, 'seed'> = {
  landPct: 30,
  continents: 4,
  sizeSpread: 0.45,
  islands: 0.4,
  plates: 9,
  volcanism: 0.5,
  mountains: 0.6,
  roughness: 0.55,
  rivers: 0.5,
  lakes: 0.4,
  erosion: 0.45,
};

export const WORLD_LIMITS = {
  landPct: [5, 95],
  continents: [1, 12],
  plates: [4, 24],
} as const;

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

export function normalizeWorldSettings(p: Partial<WorldSettings> | null | undefined): WorldSettings {
  const s = p ?? {};
  const d = WORLD_DEFAULTS;
  return {
    seed: (Math.floor(num(s.seed, 1)) >>> 0) as number,
    landPct: clamp(num(s.landPct, d.landPct), WORLD_LIMITS.landPct[0], WORLD_LIMITS.landPct[1]),
    continents: Math.round(clamp(num(s.continents, d.continents), WORLD_LIMITS.continents[0], WORLD_LIMITS.continents[1])),
    sizeSpread: clamp(num(s.sizeSpread, d.sizeSpread), 0, 1),
    islands: clamp(num(s.islands, d.islands), 0, 1),
    plates: Math.round(clamp(num(s.plates, d.plates), WORLD_LIMITS.plates[0], WORLD_LIMITS.plates[1])),
    volcanism: clamp(num(s.volcanism, d.volcanism), 0, 1),
    mountains: clamp(num(s.mountains, d.mountains), 0, 1),
    roughness: clamp(num(s.roughness, d.roughness), 0, 1),
    rivers: clamp(num(s.rivers, d.rivers), 0, 1),
    lakes: clamp(num(s.lakes, d.lakes), 0, 1),
    erosion: clamp(num(s.erosion, d.erosion), 0, 1),
  };
}

/** People-facing words for the 0..1 settings. */
export function volcanismLabel(v: number): string {
  return v < 0.05 ? 'no volcanoes' : v < 0.35 ? 'few volcanoes' : v < 0.7 ? 'some volcanoes' : 'active';
}
export function islandsLabel(v: number): string {
  return v < 0.05 ? 'None' : v < 0.35 ? 'Few' : v < 0.7 ? 'Some' : 'Many';
}
export function spreadLabel(v: number): string {
  return v < 0.25 ? 'All similar' : v < 0.6 ? 'Mixed' : v < 0.85 ? 'One large' : 'One giant';
}
export function mountainsLabel(v: number): string {
  return v < 0.3 ? 'low, worn' : v < 0.7 ? 'high' : 'towering';
}
export function riversLabel(v: number): string {
  return v < 0.2 ? 'few, big' : v < 0.6 ? 'some' : v < 0.85 ? 'many' : 'dense';
}
export function lakesLabel(v: number): string {
  return v < 0.05 ? 'none' : v < 0.35 ? 'few' : v < 0.7 ? 'some' : 'many';
}
export function erosionLabel(v: number): string {
  return v < 0.25 ? 'young, sharp' : v < 0.65 ? 'weathered' : 'old, worn';
}
