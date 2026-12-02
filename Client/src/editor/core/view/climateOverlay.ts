/** Plan 12 S4: what the climate data maps and the seasons look paint, from the compact
 * `ClimateFields` (<= 1024 wide). Pure: RGBA bytes (premultiplied), arrow lists and legend data;
 * `render/ClimateOverlayRenderer.ts` uploads them once per (fields, mode) and the legend card
 * reads the same stops, so the key always matches the picture. */
import { BIOMES, BIOME_IDS, KOPPEN_IDS, KOPPEN_NAMES, type BiomeId, type KoppenId } from '../worldgen/biomes';
import type { ClimateFields } from '../worldgen/climateRecord';
import { hash32 } from '../objects/random';
import type { DataMode, Season, TempMonth } from './mapView';

export type Rgb = readonly [number, number, number];

export interface RampStop {
  /** Value in the ramp's own unit (°C, mm/yr, 0..1). */
  at: number;
  colour: string;
}

export const TEMP_STOPS: readonly RampStop[] = [
  { at: -40, colour: '#3b1f72' },
  { at: -20, colour: '#2f5fb3' },
  { at: -5, colour: '#8fc6e8' },
  { at: 0, colour: '#e9f3f5' },
  { at: 8, colour: '#a9d98f' },
  { at: 16, colour: '#f2e27a' },
  { at: 24, colour: '#f29a45' },
  { at: 32, colour: '#d2402e' },
  { at: 40, colour: '#7a1424' },
];

export const RAIN_STOPS: readonly RampStop[] = [
  { at: 0, colour: '#c79a5a' },
  { at: 250, colour: '#e6d39a' },
  { at: 500, colour: '#bfdc8f' },
  { at: 1000, colour: '#63bb74' },
  { at: 2000, colour: '#2b96ad' },
  { at: 3000, colour: '#1f4f9b' },
  { at: 4500, colour: '#2c1d72' },
];

export const SOIL_STOPS: readonly RampStop[] = [
  { at: 0, colour: '#b8a07e' },
  { at: 0.35, colour: '#c9bf7a' },
  { at: 0.65, colour: '#7fab4e' },
  { at: 1, colour: '#2d6a2a' },
];

/** The usual Köppen map colours, softened a little so they sit over a map. */
export const KOPPEN_COLOURS: Record<KoppenId, string> = {
  Af: '#1f3fd6',
  Am: '#2f7de0',
  Aw: '#5aaef0',
  BWh: '#e8463c',
  BWk: '#f0a09a',
  BSh: '#e8a228',
  BSk: '#f2d77a',
  Cs: '#e9e23a',
  Cw: '#8fe08f',
  Cf: '#79c94a',
  Ds: '#d757c9',
  Dw: '#a7aaf0',
  Df: '#3fc8d8',
  ET: '#a8b0b4',
  EF: '#6f7478',
};

/** Overlay opacity per data mode (baked into the texture's alpha). */
const DATA_ALPHA: Record<Exclude<DataMode, 'winds'>, number> = { koppen: 0.62, temperature: 0.58, rainfall: 0.6, soil: 0.62, biomes: 0.66 };

export function hexRgb(hex: string): Rgb {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/./g, (c) => c + c) : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Linear interpolation along a ramp, clamped at both ends. */
export function rampColour(stops: readonly RampStop[], v: number): Rgb {
  if (v <= stops[0].at) return hexRgb(stops[0].colour);
  for (let i = 1; i < stops.length; i++) {
    const b = stops[i];
    if (v <= b.at) {
      const a = stops[i - 1];
      const t = (v - a.at) / (b.at - a.at || 1);
      const ca = hexRgb(a.colour);
      const cb = hexRgb(b.colour);
      return [Math.round(ca[0] + (cb[0] - ca[0]) * t), Math.round(ca[1] + (cb[1] - ca[1]) * t), Math.round(ca[2] + (cb[2] - ca[2]) * t)];
    }
  }
  return hexRgb(stops[stops.length - 1].colour);
}

/** A 256-entry lookup of a ramp over [lo, hi] (painting 0.5M px without per-px interpolation). */
function rampLut(stops: readonly RampStop[], lo: number, hi: number): Uint8Array {
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const c = rampColour(stops, lo + ((hi - lo) * i) / 255);
    lut[i * 3] = c[0];
    lut[i * 3 + 1] = c[1];
    lut[i * 3 + 2] = c[2];
  }
  return lut;
}

function put(out: Uint8Array, i: number, r: number, g: number, b: number, a: number): void {
  const o = i * 4;
  out[o] = Math.round(r * a);
  out[o + 1] = Math.round(g * a);
  out[o + 2] = Math.round(b * a);
  out[o + 3] = Math.round(255 * a);
}

/** The month's temperature for a px (annual = the mean of the two). */
export function tempAt(f: ClimateFields, i: number, month: TempMonth): number {
  return month === 'jan' ? f.tJan[i] : month === 'jul' ? f.tJul[i] : (f.tJan[i] + f.tJul[i]) / 2;
}

/** The data map as premultiplied RGBA, `f.w` x `f.h` (null for 'winds': arrows only). Land-only
 * maps leave the sea (and lakes) transparent; temperature covers the sea too. */
export function paintDataMap(f: ClimateFields, mode: DataMode, month: TempMonth = 'annual'): Uint8Array | null {
  if (mode === 'winds') return null;
  const n = f.w * f.h;
  const out = new Uint8Array(n * 4);
  const a = DATA_ALPHA[mode];
  if (mode === 'temperature') {
    const lut = rampLut(TEMP_STOPS, -40, 40);
    for (let i = 0; i < n; i++) {
      const t = tempAt(f, i, month);
      const k = Math.max(0, Math.min(255, Math.round(((t + 40) / 80) * 255))) * 3;
      put(out, i, lut[k], lut[k + 1], lut[k + 2], f.land[i] === 1 ? a : a * 0.8);
    }
    return out;
  }
  if (mode === 'rainfall' || mode === 'soil') {
    const lut = mode === 'rainfall' ? rampLut(RAIN_STOPS, 0, 4500) : rampLut(SOIL_STOPS, 0, 1);
    for (let i = 0; i < n; i++) {
      if (f.land[i] !== 1) continue;
      const v = mode === 'rainfall' ? Math.min(255, Math.round((((f.pJan[i] + f.pJul[i]) * 6) / 4500) * 255)) : f.soil[i];
      const k = v * 3;
      put(out, i, lut[k], lut[k + 1], lut[k + 2], a);
    }
    return out;
  }
  const ids: readonly string[] = mode === 'biomes' ? BIOME_IDS : KOPPEN_IDS;
  const cols = ids.map((id) => hexRgb(mode === 'biomes' ? BIOMES[id as BiomeId].colour : KOPPEN_COLOURS[id as KoppenId]));
  const src = mode === 'biomes' ? f.biome : f.koppen;
  for (let i = 0; i < n; i++) {
    if (f.land[i] !== 1) continue;
    const c = cols[src[i]];
    if (c) put(out, i, c[0], c[1], c[2], a);
  }
  return out;
}

// ------------------------------------------------------------------------------ seasons (F17)

const SNOW: Rgb = [246, 249, 252];
const SEA_ICE: Rgb = [226, 238, 246];
const AUTUMN: readonly Rgb[] = [
  [196, 92, 32],
  [214, 140, 38],
  [168, 52, 34],
  [222, 176, 60],
];
const SPRING: Rgb = [150, 205, 96];
const TAIGA = BIOME_IDS.indexOf('taiga');
const TEMPERATE = BIOME_IDS.indexOf('temperate-forest');
const GRASS = BIOME_IDS.indexOf('grassland');

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Snow cover for a temperature: none above +1 °C, full below -3 °C (a soft edge). */
export function snowCover(tC: number): number {
  return clamp01((1 - tC) / 4);
}

/** The temperature a place has in the season - its OWN hemisphere's season, so "Winter" shows
 * every place in its winter (what the DM wants to see), not one calendar month. */
export function seasonTemp(f: ClimateFields, i: number, season: Season): number {
  const y = (i / f.w) | 0;
  const north = f.lat[y] >= 0;
  const summer = north ? f.tJul[i] : f.tJan[i];
  const winter = north ? f.tJan[i] : f.tJul[i];
  if (season === 'winter') return winter;
  if (season === 'summer') return summer;
  return (summer + winter) / 2;
}

/** The seasons look as premultiplied RGBA (null when off): snow where the season is cold enough,
 * sea ice (seasonal only in winter, a little in spring and autumn; permanent always), autumn
 * colours over deciduous forest (patchy, hashed per px), fresh green in spring. */
export function paintSeason(f: ClimateFields, season: Season): Uint8Array | null {
  if (season === 'off') return null;
  const n = f.w * f.h;
  const out = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const land = f.land[i];
    if (land === 0) {
      const si = f.seaIce[i];
      const a = si === 2 ? 0.92 : si === 1 ? (season === 'winter' ? 0.85 : season === 'summer' ? 0 : 0.35) : 0;
      if (a > 0) put(out, i, SEA_ICE[0], SEA_ICE[1], SEA_ICE[2], a);
      continue;
    }
    if (f.ice[i] === 1) {
      put(out, i, SNOW[0], SNOW[1], SNOW[2], 0.9);
      continue;
    }
    const t = seasonTemp(f, i, season);
    let snow = snowCover(t) * (season === 'winter' ? 0.88 : 0.75);
    if (land === 2) snow = Math.max(snow, season === 'winter' && t < -1 ? 0.8 : 0); // frozen lakes
    if (snow > 0.02) {
      put(out, i, SNOW[0], SNOW[1], SNOW[2], snow);
      continue;
    }
    if (land !== 1) continue;
    const b = f.biome[i];
    const forest = f.forest[i] / 255;
    if (season === 'autumn' && (b === TEMPERATE || b === TAIGA) && forest > 0.05) {
      const h = hash32(i, 0xa07);
      const c = AUTUMN[h & 3];
      // Taiga is mostly evergreen: only its larches turn.
      const a = (b === TAIGA ? 0.22 : 0.5) * Math.min(1, forest * 1.2) * (0.7 + ((h >>> 8) & 255) / 850);
      put(out, i, c[0], c[1], c[2], a);
    } else if (season === 'spring' && (b === TEMPERATE || b === GRASS)) {
      put(out, i, SPRING[0], SPRING[1], SPRING[2], 0.22);
    }
  }
  return out;
}

// ------------------------------------------------------------------------------ winds and currents

export interface DataArrow {
  /** Tail, image px. */
  x: number;
  y: number;
  /** Tip offset, image px. */
  dx: number;
  dy: number;
  kind: 'wind' | 'warm' | 'cold';
}

/** Prevailing winds on a grid over everything (`perRow` arrows across), and ocean currents on a
 * finer grid over the sea, coloured by the surface anomaly (warm / cold). Image px. */
export function dataArrows(f: ClimateFields, perRow = 36): DataArrow[] {
  const W = f.canvas.width;
  const H = f.canvas.height;
  const sx = W / f.w;
  const sy = H / f.h;
  const out: DataArrow[] = [];
  const step = Math.max(2, Math.round(f.w / perRow));
  const len = step * sx * 0.8;
  for (let y = step >> 1; y < f.h; y += step) {
    const u = f.windU[y];
    const v = f.windV[y];
    const m = Math.hypot(u, v);
    if (m < 0.05) continue;
    const k = (len * Math.min(1, 0.45 + m)) / m;
    for (let x = step >> 1; x < f.w; x += step) {
      const cx = (x + 0.5) * sx;
      const cy = (y + 0.5) * sy;
      out.push({ x: cx - (u * k) / 2, y: cy + (v * k) / 2, dx: u * k, dy: -v * k, kind: 'wind' });
    }
  }
  const cstep = Math.max(2, step >> 1);
  const clen = cstep * sx * 0.85;
  for (let y = cstep >> 1; y < f.h; y += cstep) {
    for (let x = (cstep >> 1) + ((y / cstep) & 1 ? cstep >> 1 : 0); x < f.w; x += cstep) {
      const i = y * f.w + x;
      if (f.land[i] !== 0) continue;
      const u = f.currU[i] / 127;
      const v = f.currV[i] / 127;
      const m = Math.hypot(u, v);
      if (m < 0.18) continue;
      const anom = f.sstAnom[i];
      if (Math.abs(anom) < 1) continue;
      const k = (clen * Math.min(1, 0.4 + m)) / m;
      const cx = (x + 0.5) * sx;
      const cy = (y + 0.5) * sy;
      out.push({ x: cx - (u * k) / 2, y: cy + (v * k) / 2, dx: u * k, dy: -v * k, kind: anom > 0 ? 'warm' : 'cold' });
    }
  }
  return out;
}

export const ARROW_COLOURS: Record<DataArrow['kind'], string> = { wind: '#f4f1ea', warm: '#e0523c', cold: '#3b78d8' };

// ------------------------------------------------------------------------------ legend

export interface LegendSwatch {
  colour: string;
  label: string;
  /** % of land, when known. */
  pct?: number;
}

export interface Legend {
  title: string;
  note?: string;
  /** A continuous ramp, low to high. */
  ramp?: { stops: readonly RampStop[]; unit: string; ticks: number[] };
  swatches?: LegendSwatch[];
}

export interface LegendShares {
  biomes?: Partial<Record<BiomeId, number>>;
  koppen?: Partial<Record<KoppenId, number>>;
}

const byShare = (list: LegendSwatch[]) => {
  const known = list.some((s) => s.pct !== undefined);
  return known ? list.filter((s) => (s.pct ?? 0) > 0).sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0)) : list;
};

/** What the legend card shows for a data mode and / or season (null = nothing to explain). */
export function legendFor(mode: DataMode | null, month: TempMonth, season: Season, shares: LegendShares = {}): Legend | null {
  switch (mode) {
    case 'temperature':
      return { title: `Temperature · ${month === 'annual' ? 'annual mean' : month === 'jan' ? 'January' : 'July'}`, ramp: { stops: TEMP_STOPS, unit: '°C', ticks: [-40, -20, 0, 20, 40] } };
    case 'rainfall':
      return { title: 'Rainfall · a year', ramp: { stops: RAIN_STOPS, unit: 'mm', ticks: [0, 500, 1000, 2000, 4500] } };
    case 'soil':
      return { title: 'Soil fertility', ramp: { stops: SOIL_STOPS, unit: '', ticks: [0, 1] }, note: 'Poor → rich' };
    case 'biomes':
      return { title: 'Biomes', swatches: byShare(BIOME_IDS.map((id) => ({ colour: BIOMES[id].colour, label: BIOMES[id].name, ...(shares.biomes ? { pct: shares.biomes[id] ?? 0 } : {}) }))) };
    case 'koppen':
      return { title: 'Climate classes (Köppen)', swatches: byShare(KOPPEN_IDS.map((id) => ({ colour: KOPPEN_COLOURS[id], label: `${id} · ${KOPPEN_NAMES[id]}`, ...(shares.koppen ? { pct: shares.koppen[id] ?? 0 } : {}) }))) };
    case 'winds':
      return {
        title: 'Winds & currents',
        swatches: [
          { colour: ARROW_COLOURS.wind, label: 'Prevailing wind' },
          { colour: ARROW_COLOURS.warm, label: 'Warm current' },
          { colour: ARROW_COLOURS.cold, label: 'Cold current' },
        ],
      };
    default:
      break;
  }
  if (season === 'off') return null;
  const swatches: LegendSwatch[] = [{ colour: '#f6f9fc', label: season === 'summer' ? 'Snow that never melts' : 'Snow' }, { colour: '#e2eef6', label: 'Sea ice' }];
  if (season === 'autumn') swatches.push({ colour: '#d68c26', label: 'Autumn leaves' });
  if (season === 'spring') swatches.push({ colour: '#96cd60', label: 'Spring green' });
  return { title: `Season · ${season[0].toUpperCase()}${season.slice(1)}`, note: 'Each place in its own hemisphere’s season.', swatches };
}
