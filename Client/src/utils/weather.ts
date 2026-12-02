/** Plan 12 S10: the weather of the day, from a place's climate (`ClimateSample`) and the world
 * calendar. Deterministic - integer hashes of (seed, day), never `Math.random` - so the same day
 * always has the same weather and the DM can look ahead.
 *
 * Model, in short: the seasonal mean interpolates the climate's January / July figures by the
 * calendar's northern year fraction (with a ~month of lag, like real seasons); days are grouped
 * into FRONTS of 2-4 days (blocks of 6 days split at a hashed point), each with its own wet / dry
 * draw, cloud, temperature anomaly and wind, which is where day-to-day persistence comes from; a
 * slower value noise (period ~9 days) adds warm and cold spells. Pure; `weather.test.ts`. */
import type { AbsDay, ClimateSample, CompassPoint, DayWeather, TerrainClass, WeatherCondition, WorldCalendar } from '../types/tableTop';
import { seasonOf } from './worldCalendar';

// ---------------------------------------------------------------------------------------------
// Presets

export interface ClimatePreset {
  id: string;
  label: string;
  sample: ClimateSample;
}

const preset = (id: string, label: string, janC: number, julC: number, janRainMm: number, julRainMm: number, latitude: number, coastal: boolean, elevationM = 100, biome: string | null = null): ClimatePreset => ({
  id,
  label,
  sample: { janC, julC, janRainMm, julRainMm, latitude, elevationM, biome, coastal, source: 'preset', label },
});

/** Real-world-plausible climates (monthly mean temperature, rain per month). */
export const CLIMATE_PRESETS: readonly ClimatePreset[] = [
  preset('temperate', 'Temperate', 2, 18, 60, 65, 50, false), // inland western Europe
  preset('maritime', 'Maritime', 5, 16, 110, 75, 53, true), // a wet western coast
  preset('continental', 'Continental', -10, 21, 30, 85, 52, false), // the steppe's edge
  preset('mediterranean', 'Mediterranean', 10, 26, 85, 5, 38, true), // wet winter, dry summer
  preset('desert', 'Desert', 13, 34, 6, 2, 26, false, 300, 'desert'),
  preset('tropical', 'Tropical rainforest', 26, 27, 250, 190, 2, false, 100, 'jungle'),
  preset('monsoon', 'Monsoon', 20, 28, 10, 320, 20, true),
  preset('highland', 'Highland', -3, 12, 90, 120, 46, false, 1800, 'mountains'),
  preset('subarctic', 'Subarctic', -22, 16, 25, 60, 63, false, 200, 'forest'),
  preset('arctic', 'Arctic', -28, 4, 10, 25, 72, true, 50, 'snow'),
];

export const DEFAULT_CLIMATE_PRESET = 'temperate';

export function climatePreset(id: string | null | undefined): ClimateSample {
  return { ...(CLIMATE_PRESETS.find((p) => p.id === id) ?? CLIMATE_PRESETS[0]).sample };
}

// ---------------------------------------------------------------------------------------------
// Climate from terrain

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round1 = (v: number) => Math.round(v * 10) / 10;

const TERRAIN_ELEVATION_GUESS: Partial<Record<TerrainClass, number>> = { hills: 600, mountains: 2200, snow: 400 };
const TERRAIN_RAIN: Partial<Record<TerrainClass, number>> = {
  desert: 0.1, steppe: 0.55, jungle: 1.8, marsh: 1.35, forest: 1.15, hills: 1.1, mountains: 1.3, snow: 0.6, plains: 0.95, land: 1, road: 1,
};

/** A believable climate for a terrain class at a latitude (deg, + north; null = 45 N) and
 * elevation: sea-level mean from latitude, -6.5 C per km, the seasonal swing growing with latitude
 * and shrinking on a coast, rain by latitude belt x the terrain (deserts dry, jungle and marsh wet),
 * shifted by the world engine's temperature / rainfall settings when the map has a world. */
export function climateFromTerrain(
  terrain: TerrainClass,
  latitude: number | null,
  elevationM: number,
  world?: { temperature: number; rainfall: number } | null,
  coastal = false,
): ClimateSample {
  const lat = latitude === null || !Number.isFinite(latitude) ? 45 : clamp(latitude, -90, 90);
  const a = Math.abs(lat);
  const elev = Math.max(0, Number.isFinite(elevationM) && elevationM > 0 ? elevationM : TERRAIN_ELEVATION_GUESS[terrain] ?? 0);
  const isCoast = coastal || terrain === 'sea';
  let mean = 28 - 0.0072 * a * a - 6.5 * (elev / 1000) + (world ? clamp(world.temperature, -30, 50) - 14 : 0);
  let amp = (0.5 + 0.25 * a) * (isCoast ? 0.5 : 1);
  if (terrain === 'desert' || terrain === 'steppe') amp *= 1.2;
  if (terrain === 'jungle') {
    mean = Math.max(mean, 24);
    amp = Math.min(amp, 2);
  }
  if (terrain === 'snow') mean = Math.min(mean, -8);
  // Rain by belt: equatorial wet, subtropical dry, mid-latitude moderate, polar dry.
  let annual: number; // mm / month mean
  let summerShare: number; // 0.5 = even, 1 = all in the local summer
  if (a < 10) [annual, summerShare] = [180, 0.5];
  else if (a < 20) [annual, summerShare] = [110, 0.8];
  else if (a < 35) [annual, summerShare] = [35, 0.55];
  else if (a < 60) [annual, summerShare] = [70, 0.5];
  else [annual, summerShare] = [30, 0.6];
  if (isCoast) annual *= 1.2;
  annual *= TERRAIN_RAIN[terrain] ?? 1;
  if (terrain === 'jungle') annual = Math.max(annual, 150);
  if (world) annual *= 0.2 + 1.6 * clamp(world.rainfall, 0, 1);
  const summerRain = annual * 2 * summerShare;
  const winterRain = annual * 2 * (1 - summerShare);
  const north = lat >= 0;
  return {
    janC: round1(north ? mean - amp : mean + amp),
    julC: round1(north ? mean + amp : mean - amp),
    janRainMm: Math.round(north ? winterRain : summerRain),
    julRainMm: Math.round(north ? summerRain : winterRain),
    latitude: lat,
    elevationM: Math.round(elev),
    biome: terrain,
    coastal: isCoast,
    source: 'terrain',
  };
}

// ---------------------------------------------------------------------------------------------
// Hashing and noise

function hash3(seed: number, channel: number, k: number): number {
  let h = Math.imul((seed | 0) ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13) ^ Math.imul(channel | 0, 0xc2b2ae35), 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 15) ^ Math.imul(k | 0, 0x165667b1), 0x85ebca6b);
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/** Smooth value noise over days, in [0, 1). */
function dayNoise(seed: number, channel: number, day: number, period: number): number {
  const t = day / period;
  const k = Math.floor(t);
  const f = t - k;
  const s = f * f * (3 - 2 * f);
  return hash3(seed, channel, k) * (1 - s) + hash3(seed, channel, k + 1) * s;
}

/** The front a day belongs to: 6-day blocks split into two fronts at a hashed day (2, 3 or 4). */
function frontOf(seed: number, day: number): number {
  const b = Math.floor(day / 6);
  const r = day - b * 6;
  const split = 2 + Math.floor(hash3(seed, 101, b) * 3);
  return b * 2 + (r < split ? 0 : 1);
}

// ---------------------------------------------------------------------------------------------
// The day's weather

const COMPASS: CompassPoint[] = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const COMPASS_NAMES: Record<CompassPoint, string> = {
  N: 'north', NE: 'north-east', E: 'east', SE: 'south-east', S: 'south', SW: 'south-west', W: 'west', NW: 'north-west',
};

interface RawDay {
  highC: number;
  lowC: number;
  condition: WeatherCondition;
  heavy: boolean;
  windFrom: CompassPoint;
  windKph: number;
  windLabel: DayWeather['windLabel'];
}

function windLabelOf(kph: number): DayWeather['windLabel'] {
  if (kph < 6) return 'calm';
  if (kph < 20) return 'light';
  if (kph < 39) return 'moderate';
  if (kph < 62) return 'strong';
  return 'gale';
}

/** The prevailing wind's FROM bearing (deg, 0 = north, clockwise) by latitude belt. */
function prevailingFrom(lat: number): number {
  const a = Math.abs(lat);
  const north = lat >= 0;
  if (a < 30) return north ? 45 : 135; // trades: NE / SE
  if (a < 60) return north ? 240 : 300; // westerlies: SW / NW
  return north ? 60 : 120; // polar easterlies
}

function seasonal(janV: number, julV: number, northFraction: number): number {
  // northFraction: 0 = northern midwinter; temperatures lag the solstice by ~a month.
  const c = Math.cos(2 * Math.PI * (northFraction - 0.07));
  return (janV + julV) / 2 - ((julV - janV) / 2) * c;
}

function computeDay(climate: ClimateSample, cal: WorldCalendar, absDay: AbsDay, seed: number): RawDay {
  const day = Math.floor(absDay);
  const s = seed | 0;
  const nf = seasonOf(cal, day, 45).yearFraction;
  const mean = seasonal(climate.janC, climate.julC, nf);
  const rainMm = Math.max(0, seasonal(climate.janRainMm, climate.julRainMm, nf));
  const swingHot = Math.max(climate.janC, climate.julC);
  const front = frontOf(s, day);

  // Temperature: the front's anomaly + a slow spell + a little daily jitter.
  const amp = climate.coastal ? 3 : 4.5;
  const anomaly = (hash3(s, 1, front) - 0.5) * 2 * amp * 0.6 + (dayNoise(s, 2, day, 9) - 0.5) * 2 * amp * 0.6 + (hash3(s, 3, day) - 0.5) * 1.5;
  const wetness = rainMm / (rainMm + 45); // share of wet days
  const range = (climate.coastal ? 6 : 9) + 7 * (1 - wetness) * (climate.coastal ? 0.5 : 1);

  // Wet or dry: per front, then per day.
  const wetFront = hash3(s, 4, front) < wetness;
  const wet = wetFront ? hash3(s, 5, day) < 0.85 : hash3(s, 5, day) < wetness * 0.08;
  const cloud = wetFront ? 0.65 + 0.35 * hash3(s, 6, day) : hash3(s, 6, front) * (0.4 + 0.6 * wetness) + 0.15 * hash3(s, 7, day);
  // Cloud keeps the day cooler and the night warmer.
  let high = mean + anomaly + range / 2 - (cloud - 0.4) * 3;
  let low = mean + anomaly - range / 2 + (cloud - 0.4) * 2;
  if (low > high - 1) low = high - 1;

  // Wind: the belt's direction, veered by the front; strength from the front and the day.
  const veer = (hash3(s, 8, front) - 0.5) * 200 + (hash3(s, 9, day) - 0.5) * 50;
  const bearing = ((prevailingFrom(climate.latitude) + veer) % 360 + 360) % 360;
  const windFrom = COMPASS[Math.round(bearing / 45) % 8];
  const gust = hash3(s, 10, front);
  let windKph = 3 + gust * gust * 38 + hash3(s, 11, day) * 10 + (climate.coastal ? 6 : 0) + (wetFront ? 6 : 0);

  let condition: WeatherCondition;
  let heavy = false;
  if (wet) {
    const intensity = hash3(s, 12, day) * 0.75 + Math.min(1, rainMm / 220) * 0.25;
    heavy = intensity > 0.68;
    const t = (high + low) / 2;
    if (high <= 0.5 || t <= -1) {
      condition = 'snow';
      if (heavy && hash3(s, 13, front) < 0.5) {
        windKph = Math.max(windKph, 45 + hash3(s, 14, day) * 25);
        condition = 'blizzard';
      }
    } else if (t <= 2) {
      condition = 'sleet';
    } else {
      // Storms: hot, wet seasons.
      const stormChance = clamp((high - 18) / 15, 0, 1) * clamp(rainMm / 150, 0, 1) * 0.7;
      if (heavy && hash3(s, 15, day) < stormChance + 0.08) {
        condition = 'storm';
        windKph = Math.max(windKph, 35 + hash3(s, 16, day) * 30);
      } else condition = intensity < 0.3 ? 'drizzle' : 'rain';
    }
    if (condition === 'storm' || condition === 'blizzard') heavy = true;
  } else {
    const marsh = climate.biome === 'marsh' || climate.biome === 'swamp';
    const coolSeason = clamp((swingHot - mean) / 12, 0, 1);
    const fogChance = (climate.coastal ? 0.1 : 0.03) + (marsh ? 0.12 : 0) + 0.05 * coolSeason;
    if (windKph < 20 && hash3(s, 17, day) < fogChance) condition = 'fog';
    else condition = cloud < 0.3 ? 'clear' : cloud < 0.6 ? 'partly' : 'overcast';
  }
  if (condition === 'fog') windKph = Math.min(windKph, 8);
  if (condition === 'clear' && !wetFront) high += 1;
  windKph = Math.round(windKph);
  return { highC: Math.round(high), lowC: Math.round(low), condition, heavy, windFrom, windKph, windLabel: windLabelOf(windKph) };
}

const isWet = (c: WeatherCondition) => c === 'drizzle' || c === 'rain' || c === 'storm' || c === 'snow' || c === 'blizzard' || c === 'sleet';

function conditionPhrase(d: RawDay): string {
  switch (d.condition) {
    case 'clear': return 'clear skies';
    case 'partly': return 'some cloud';
    case 'overcast': return 'overcast';
    case 'fog': return 'fog';
    case 'drizzle': return 'drizzle';
    case 'rain': return d.heavy ? 'heavy rain' : 'light rain';
    case 'storm': return 'thunderstorms';
    case 'snow': return d.heavy ? 'heavy snow' : 'light snow';
    case 'blizzard': return 'a blizzard';
    case 'sleet': return 'sleet';
  }
}

function summaryOf(d: RawDay): string {
  let phrase = conditionPhrase(d);
  if (d.windLabel === 'calm') return `${d.highC}°C, ${phrase}${d.condition === 'clear' || d.condition === 'partly' ? ' and calm' : ''}`;
  if (d.windLabel === 'strong') phrase += ' and a strong wind';
  else if (d.windLabel === 'gale') phrase += ' and a gale';
  return `${d.highC}°C, ${phrase} from the ${COMPASS_NAMES[d.windFrom]}`;
}

function tomorrowOf(today: RawDay, next: RawDay): string {
  const wetToday = isWet(today.condition);
  const wetNext = isWet(next.condition);
  if (wetToday && !wetNext) return 'clearing tomorrow';
  if (!wetToday && wetNext) {
    if (next.condition === 'storm') return 'storms tomorrow';
    if (next.condition === 'snow' || next.condition === 'blizzard') return 'snow tomorrow';
    return 'rain tomorrow';
  }
  if (next.highC - today.highC <= -5) return 'colder tomorrow';
  if (next.highC - today.highC >= 5) return 'warmer tomorrow';
  const windy = (w: RawDay) => w.windLabel === 'strong' || w.windLabel === 'gale';
  if (windy(next) && !windy(today)) return 'windy tomorrow';
  if (!wetNext && today.condition === 'fog' && next.condition !== 'fog') return 'clearer tomorrow';
  return 'much the same tomorrow';
}

function effectsOf(d: RawDay): string[] {
  const out: string[] = [];
  if (d.heavy && isWet(d.condition)) {
    const what = d.condition === 'snow' || d.condition === 'blizzard' ? 'Heavy snow' : 'Heavy rain';
    out.push(`${what}: the area is lightly obscured - disadvantage on Wisdom (Perception) checks that rely on sight; open flames are put out and hearing-based Perception checks have disadvantage.`);
  }
  if (d.condition === 'fog') out.push('Fog: the area is lightly obscured, heavily obscured where the fog is thick.');
  if (d.windLabel === 'strong' || d.windLabel === 'gale') {
    out.push('Strong wind: disadvantage on ranged weapon attacks and on hearing-based Perception checks; open flames are put out; flying creatures must land at the end of their turn or fall.');
  }
  if (d.lowC <= -18) out.push('Extreme cold: without cold-weather gear, a DC 10 Constitution saving throw each hour or gain a level of exhaustion.');
  if (d.highC >= 38) out.push('Extreme heat: without drinking water, a Constitution saving throw each hour (DC 5, +1 per hour) or gain a level of exhaustion.');
  return out;
}

/** The weather of `absDay` at a place with `climate`. Deterministic in (climate, calendar, day, seed). */
export function weatherFor(climate: ClimateSample, cal: WorldCalendar, absDay: AbsDay, seed: number): DayWeather {
  const today = computeDay(climate, cal, absDay, seed);
  const next = computeDay(climate, cal, Math.floor(absDay) + 1, seed);
  return {
    highC: today.highC,
    lowC: today.lowC,
    condition: today.condition,
    windFrom: today.windFrom,
    windKph: today.windKph,
    windLabel: today.windLabel,
    summary: summaryOf(today),
    tomorrow: tomorrowOf(today, next),
    effects: effectsOf(today),
  };
}

/** `n` days of weather from `startDay`. */
export function weatherOutlook(climate: ClimateSample, cal: WorldCalendar, startDay: AbsDay, n: number, seed: number): DayWeather[] {
  const out: DayWeather[] = [];
  const count = Math.max(0, Math.min(4000, Math.floor(n)));
  for (let i = 0; i < count; i++) out.push(weatherFor(climate, cal, Math.floor(startDay) + i, seed));
  return out;
}
