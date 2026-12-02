/** Plan 12 S4: what the climate and biome stages leave in `doc.worldgen.climate` (a few kB - the
 * fields themselves are rebuilt from the settings), and `ClimateFields`, the compact per-px fields
 * the data maps, the seasons view and the "what's here" probe read (rebuilt on demand in a worker,
 * never stored). Pure. */
import { BIOMES, BIOME_IDS, KOPPEN_IDS, KOPPEN_NAMES, type BiomeId, type BiomeResult, type FertileKind, type FertileSpot, type KoppenId } from './biomes';
import { dayLengthH, growingMonths, type ClimateCurrent, type ClimateGlacier, type ClimateIceMark, type ClimateMonsoon, type ClimatePt, type ClimateResult, type ClimateTide, type GlacierKind, type IceMarkKind, type TideKind } from './climate';
import type { WorldProjection } from './settings';

export interface ClimateRecordData {
  /** Area-weighted mean surface temperature, °C (everything / land only). */
  meanTempC: number;
  landMeanTempC: number;
  /** The tropics reach this latitude, the polar circles start at 90 - tilt. */
  tropicsLat: number;
  polarCircleLat: number;
  /** % of land. */
  biomes: Partial<Record<BiomeId, number>>;
  koppen: Partial<Record<KoppenId, number>>;
  forestPct: number;
  iceCapPct: number;
  seaIce: { seasonalPct: number; permanentPct: number };
  monsoons: ClimateMonsoon[];
  currents: ClimateCurrent[];
  fogCoasts: Array<ClimatePt & { id: string }>;
  glaciers: ClimateGlacier[];
  iceMarks: ClimateIceMark[];
  tides: ClimateTide[];
  fertile: FertileSpot[];
}

export function climateRecord(c: ClimateResult, b: BiomeResult, tilt: number): ClimateRecordData {
  return {
    meanTempC: c.meanTempC,
    landMeanTempC: c.landMeanTempC,
    tropicsLat: Math.round(tilt * 10) / 10,
    polarCircleLat: Math.round((90 - tilt) * 10) / 10,
    biomes: b.biomeShare,
    koppen: b.koppenShare,
    forestPct: b.forestPct,
    iceCapPct: c.iceCapPct,
    seaIce: c.seaIceShare,
    monsoons: c.monsoons,
    currents: c.currents,
    fogCoasts: c.fogCoasts,
    glaciers: c.glaciers,
    iceMarks: c.iceMarks,
    tides: c.tides,
    fertile: b.fertile,
  };
}

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const arr = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const pts = <T extends string>(v: unknown, kinds: readonly T[] | null) =>
  arr(v)
    .filter((p) => typeof p.id === 'string' && (!kinds || (kinds as readonly unknown[]).includes(p.kind)))
    .map((p): Record<string, unknown> & { id: string; x: number; y: number } => ({ ...p, id: p.id as string, x: num(p.x), y: num(p.y) }));
const shares = <K extends string>(v: unknown, ids: readonly K[]): Partial<Record<K, number>> => {
  const out: Partial<Record<K, number>> = {};
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v as Record<string, unknown>)) if ((ids as readonly string[]).includes(k) && typeof x === 'number') out[k as K] = x;
  return out;
};

export function normalizeClimateRecord(raw: unknown): ClimateRecordData | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const si = (r.seaIce ?? {}) as Record<string, unknown>;
  return {
    meanTempC: num(r.meanTempC),
    landMeanTempC: num(r.landMeanTempC),
    tropicsLat: num(r.tropicsLat, 23.5),
    polarCircleLat: num(r.polarCircleLat, 66.5),
    biomes: shares(r.biomes, BIOME_IDS),
    koppen: shares(r.koppen, KOPPEN_IDS),
    forestPct: num(r.forestPct),
    iceCapPct: num(r.iceCapPct),
    seaIce: { seasonalPct: num(si.seasonalPct), permanentPct: num(si.permanentPct) },
    monsoons: pts(r.monsoons, null).map((p) => ({ id: p.id, x: p.x, y: p.y, strength: num(p.strength), wetSeason: p.wetSeason === 'jan' ? 'jan' : 'jul' })),
    currents: pts(r.currents, ['warm', 'cold'] as const).map((p) => ({ id: p.id, x: p.x, y: p.y, kind: p.kind as 'warm' | 'cold', anomalyC: num(p.anomalyC) })),
    fogCoasts: pts(r.fogCoasts, null).map((p) => ({ id: p.id, x: p.x, y: p.y })),
    glaciers: pts(r.glaciers, ['ice-cap', 'glacier'] as const).map((p) => ({ id: p.id, x: p.x, y: p.y, kind: p.kind as GlacierKind })),
    iceMarks: pts(r.iceMarks, ['fjord', 'lake-district', 'u-valley', 'moraine'] as const).map((p) => ({ id: p.id, x: p.x, y: p.y, kind: p.kind as IceMarkKind })),
    tides: pts(r.tides, ['funnel-bay', 'tidal-island'] as const).map((p) => ({ id: p.id, x: p.x, y: p.y, kind: p.kind as TideKind, rangeM: num(p.rangeM) })),
    fertile: pts(r.fertile, ['floodplain', 'delta', 'volcanic', 'grassland'] as const).map((p) => ({ id: p.id, x: p.x, y: p.y, kind: p.kind as FertileKind, soil: num(p.soil) })),
  };
}

// ------------------------------------------------------------------------------ compact fields

/** Per-px fields for the data maps / seasons / probe, at most 1024 wide. Plain typed arrays so they
 * cross a worker boundary by structured clone. */
export interface ClimateFields {
  w: number;
  h: number;
  projection: WorldProjection;
  /** Canvas the fields cover. */
  canvas: { width: number; height: number };
  tilt: number;
  /** Latitude per row, degrees. */
  lat: Float32Array;
  /** 1 land, 0 sea, 2 lake. */
  land: Uint8Array;
  /** BIOME_IDS index, 255 sea / lake. */
  biome: Uint8Array;
  /** KOPPEN_IDS index, 255 sea. */
  koppen: Uint8Array;
  /** °C, rounded. */
  tJan: Int8Array;
  tJul: Int8Array;
  /** mm per month. */
  pJan: Uint16Array;
  pJul: Uint16Array;
  /** 0..255 */
  forest: Uint8Array;
  soil: Uint8Array;
  /** 0 open, 1 winter, 2 all year. */
  seaIce: Uint8Array;
  /** 0 none, 1 ice now, 2 old ice. */
  ice: Uint8Array;
  /** Metres above the sea. */
  elevM: Int16Array;
  /** Tide range, decimetres (0..255). */
  tideDm: Uint8Array;
  /** 0..255 */
  monsoon: Uint8Array;
  /** Sea px: current east / north (-127..127) and surface anomaly °C. */
  currU: Int8Array;
  currV: Int8Array;
  sstAnom: Int8Array;
  /** Plan 12 S8 (magic/faults.ts): 0..255 closeness to a plate boundary or old suture, and its
   * FAULT_KINDS index. Absent from fields built before S8. */
  fault?: Uint8Array;
  faultKind?: Uint8Array;
  /** Wind per row (annual), -1..1. */
  windU: Float32Array;
  windV: Float32Array;
}

const i8 = (v: number) => (v < -127 ? -127 : v > 127 ? 127 : Math.round(v));

/** Down-sample (nearest) the stages' fields to <= maxW wide. */
export function climateFieldsOf(c: ClimateResult, b: BiomeResult, lakeField: Float32Array, projection: WorldProjection, canvas: { width: number; height: number }, tilt: number, maxW = 1024): ClimateFields {
  const step = Math.max(1, Math.ceil(c.w / maxW));
  const w = Math.max(1, Math.floor(c.w / step));
  const h = Math.max(1, Math.floor(c.h / step));
  const n = w * h;
  const f: ClimateFields = {
    w,
    h,
    projection,
    canvas: { ...canvas },
    tilt,
    lat: new Float32Array(h),
    land: new Uint8Array(n),
    biome: new Uint8Array(n),
    koppen: new Uint8Array(n),
    tJan: new Int8Array(n),
    tJul: new Int8Array(n),
    pJan: new Uint16Array(n),
    pJul: new Uint16Array(n),
    forest: new Uint8Array(n),
    soil: new Uint8Array(n),
    seaIce: new Uint8Array(n),
    ice: new Uint8Array(n),
    elevM: new Int16Array(n),
    tideDm: new Uint8Array(n),
    monsoon: new Uint8Array(n),
    currU: new Int8Array(n),
    currV: new Int8Array(n),
    sstAnom: new Int8Array(n),
    windU: new Float32Array(h),
    windV: new Float32Array(h),
  };
  for (let y = 0; y < h; y++) {
    const sy = Math.min(c.h - 1, y * step + (step >> 1));
    f.lat[y] = c.lat[sy];
    f.windU[y] = c.windU[sy];
    f.windV[y] = c.windV[sy];
    for (let x = 0; x < w; x++) {
      const sx = Math.min(c.w - 1, x * step + (step >> 1));
      const s = sy * c.w + sx;
      const i = y * w + x;
      f.land[i] = c.land[s] ? (lakeField[s] > 0 ? 2 : 1) : 0;
      f.biome[i] = b.biome[s];
      f.koppen[i] = b.koppen[s];
      f.tJan[i] = i8(c.tJan[s]);
      f.tJul[i] = i8(c.tJul[s]);
      f.pJan[i] = Math.min(65535, Math.round(c.pJan[s]));
      f.pJul[i] = Math.min(65535, Math.round(c.pJul[s]));
      f.forest[i] = b.forest[s];
      f.soil[i] = b.soil[s];
      f.seaIce[i] = c.seaIce[s];
      f.ice[i] = c.ice[s];
      f.elevM[i] = Math.max(-32768, Math.min(32767, Math.round(c.elevM[s])));
      f.tideDm[i] = Math.min(255, Math.round(c.tide[s] * 10));
      f.monsoon[i] = Math.round(c.monsoon[s] * 255);
      f.currU[i] = i8(c.currU[s] * 127);
      f.currV[i] = i8(c.currV[s] * 127);
      f.sstAnom[i] = i8(c.sstAnom[s]);
    }
  }
  return f;
}

/** What the probe ("what's here") shows for an image point. */
export interface ClimateProbe {
  land: boolean;
  lake: boolean;
  latDeg: number;
  biome: BiomeId | null;
  biomeName: string | null;
  koppen: KoppenId | null;
  koppenName: string | null;
  tJanC: number;
  tJulC: number;
  /** The warmest / coldest month of the place's own hemisphere. */
  summerC: number;
  winterC: number;
  rainMm: number;
  /** 0..1 */
  soil: number;
  forest: number;
  elevM: number;
  seaIce: 'none' | 'winter' | 'all year';
  ice: 'none' | 'ice' | 'old ice';
  monsoon: boolean;
  dayLengthH: number;
  growingMonths: number;
  /** Encounter / random-table tags (F3). */
  env: string[];
}

export function fieldIndex(f: ClimateFields, imgX: number, imgY: number): number {
  let x = Math.floor((imgX / f.canvas.width) * f.w);
  const y = Math.min(f.h - 1, Math.max(0, Math.floor((imgY / f.canvas.height) * f.h)));
  if (f.projection === 'sphere') x = ((x % f.w) + f.w) % f.w;
  else x = Math.min(f.w - 1, Math.max(0, x));
  return y * f.w + x;
}

export function probeClimate(f: ClimateFields, imgX: number, imgY: number): ClimateProbe {
  const i = fieldIndex(f, imgX, imgY);
  const y = (i / f.w) | 0;
  const lat = f.lat[y];
  const north = lat >= 0;
  const b = f.biome[i] < BIOME_IDS.length ? BIOME_IDS[f.biome[i]] : null;
  const k = f.koppen[i] < KOPPEN_IDS.length ? KOPPEN_IDS[f.koppen[i]] : null;
  const land = f.land[i] === 1;
  const env = b ? [...BIOMES[b].env] : [];
  // a coast within a couple of px adds env:coast
  if (land) {
    const x = i % f.w;
    let coast = false;
    for (let dy = -2; dy <= 2 && !coast; dy++)
      for (let dx = -2; dx <= 2 && !coast; dx++) {
        const yy = y + dy;
        let xx = x + dx;
        if (yy < 0 || yy >= f.h) continue;
        if (xx < 0 || xx >= f.w) {
          if (f.projection !== 'sphere') continue;
          xx = (xx + f.w) % f.w;
        }
        if (f.land[yy * f.w + xx] === 0) coast = true;
      }
    if (coast && !env.includes('env:coast')) env.push('env:coast');
    if (f.elevM[i] > 1500 && !env.includes('env:mountain')) env.push('env:mountain');
    else if (f.elevM[i] > 600 && !env.includes('env:hills')) env.push('env:hills');
  } else if (f.land[i] === 0) env.push('env:sea');
  const tJan = f.tJan[i];
  const tJul = f.tJul[i];
  return {
    land,
    lake: f.land[i] === 2,
    latDeg: Math.round(lat * 10) / 10,
    biome: b,
    biomeName: b ? BIOMES[b].name : null,
    koppen: k,
    koppenName: k ? KOPPEN_NAMES[k] : null,
    tJanC: tJan,
    tJulC: tJul,
    summerC: north ? tJul : tJan,
    winterC: north ? tJan : tJul,
    rainMm: (f.pJan[i] + f.pJul[i]) * 6,
    soil: Math.round((f.soil[i] / 255) * 100) / 100,
    forest: Math.round((f.forest[i] / 255) * 100) / 100,
    elevM: f.elevM[i],
    seaIce: f.seaIce[i] === 2 ? 'all year' : f.seaIce[i] === 1 ? 'winter' : 'none',
    ice: f.ice[i] === 1 ? 'ice' : f.ice[i] === 2 ? 'old ice' : 'none',
    monsoon: f.monsoon[i] > 110,
    dayLengthH: dayLengthH(lat, f.tilt),
    growingMonths: land ? growingMonths(tJan, tJul) : 0,
    env,
  };
}
