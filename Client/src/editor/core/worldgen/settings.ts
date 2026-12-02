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
  /** Plan 12 S4: the world's mean surface temperature, °C (-5 ice age .. 30 hothouse; Earth 14). */
  temperature: number;
  /** S4, 0..1: arid .. soaked (0.5 = Earth-like rainfall). */
  rainfall: number;
  /** S4: axial tilt in degrees, 0..60 (Earth 23.5) - how wide the tropics and polar circles are and
   * how harsh winters get. */
  tilt: number;
  /** S4: moons 0..4 (tides). */
  moons: number;
  /** S4, -1..1: less .. more ice than the temperature alone gives (ice caps and glaciers). */
  iceCaps: number;
  /** S4, flat maps only: the latitudes of the top and bottom edges, degrees (north +). A globe always
   * spans 90..-90. */
  latNorth: number;
  latSouth: number;
  /** S4: paint the biomes onto a texture layer ("Biomes") when the world is generated. */
  paintBiomes: boolean;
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
  temperature: 14,
  rainfall: 0.5,
  tilt: 23.5,
  moons: 1,
  iceCaps: 0,
  latNorth: 60,
  latSouth: 20,
  paintBiomes: true,
};

export const WORLD_LIMITS = {
  landPct: [5, 95],
  continents: [1, 12],
  plates: [4, 24],
  temperature: [-5, 30],
  tilt: [0, 60],
  moons: [0, 4],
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
    temperature: clamp(num(s.temperature, d.temperature), WORLD_LIMITS.temperature[0], WORLD_LIMITS.temperature[1]),
    rainfall: clamp(num(s.rainfall, d.rainfall), 0, 1),
    tilt: clamp(num(s.tilt, d.tilt), WORLD_LIMITS.tilt[0], WORLD_LIMITS.tilt[1]),
    moons: Math.round(clamp(num(s.moons, d.moons), WORLD_LIMITS.moons[0], WORLD_LIMITS.moons[1])),
    iceCaps: clamp(num(s.iceCaps, d.iceCaps), -1, 1),
    latNorth: clamp(num(s.latNorth, d.latNorth), -90, 90),
    latSouth: clamp(num(s.latSouth, d.latSouth), -90, 90),
    paintBiomes: typeof s.paintBiomes === "boolean" ? s.paintBiomes : d.paintBiomes,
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

/** S4 people-facing words. */
export function temperatureLabel(c: number): string {
  return c <= 2 ? "Ice age" : c <= 9 ? "Cold" : c <= 12 ? "Cool" : c < 17 ? "Temperate" : c < 22 ? "Warm" : "Hothouse";
}
export function rainfallLabel(v: number): string {
  return v < 0.15 ? "arid" : v < 0.38 ? "dry" : v < 0.62 ? "Earth-like rain" : v < 0.85 ? "wet" : "soaked";
}
export function tiltLabel(deg: number): string {
  return deg < 5 ? "no seasons" : deg < 15 ? "mild seasons" : deg < 32 ? "Earth-like seasons" : deg < 45 ? "harsh seasons" : "extreme seasons";
}
export function iceCapsLabel(v: number): string {
  return v < -0.6 ? "almost none" : v < -0.2 ? "less" : v <= 0.2 ? "from temperature" : v <= 0.6 ? "more" : "much more";
}
