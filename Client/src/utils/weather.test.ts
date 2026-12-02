import { describe, expect, it } from 'vitest';
import type { ClimateSample } from '../types/tableTop';
import { CLIMATE_PRESETS, climateFromTerrain, climatePreset, weatherFor, weatherOutlook } from './weather';
import { CALENDAR_PRESETS, DEFAULT_CALENDAR, dayOf } from './worldCalendar';

const earth = CALENDAR_PRESETS.find((p) => p.id === 'earthlike')!.calendar;
const wetKinds = new Set(['drizzle', 'rain', 'storm', 'snow', 'blizzard', 'sleet']);

function corr(a: number[], b: number[]): number {
  const n = a.length;
  const ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return num / Math.sqrt(da * db);
}

describe('weather', () => {
  it('has the presets', () => {
    expect(CLIMATE_PRESETS.map((p) => p.id)).toEqual(expect.arrayContaining(['temperate', 'maritime', 'continental', 'mediterranean', 'desert', 'tropical', 'highland', 'subarctic', 'arctic']));
    expect(climatePreset('nope').label).toBe('Temperate');
  });

  it('is deterministic and varies with the seed', () => {
    const c = climatePreset('temperate');
    const a = weatherOutlook(c, DEFAULT_CALENDAR, 500, 60, 7);
    expect(weatherOutlook(c, DEFAULT_CALENDAR, 500, 60, 7)).toEqual(a);
    expect(weatherOutlook(c, DEFAULT_CALENDAR, 500, 60, 8)).not.toEqual(a);
  });

  it('deserts rarely rain, tropics never snow', () => {
    const desert = weatherOutlook(climatePreset('desert'), earth, 0, 365 * 3, 3);
    expect(desert.filter((w) => wetKinds.has(w.condition)).length / desert.length).toBeLessThan(0.1);
    const tropic = weatherOutlook(climatePreset('tropical'), earth, 0, 365 * 3, 3);
    expect(tropic.some((w) => w.condition === 'snow' || w.condition === 'blizzard' || w.condition === 'sleet')).toBe(false);
    expect(tropic.filter((w) => wetKinds.has(w.condition)).length / tropic.length).toBeGreaterThan(0.5);
  });

  it('arctic winters snow and never rain', () => {
    const jan = dayOf(earth, { year: 1492, month: 0, day: 1 });
    const days = weatherOutlook(climatePreset('arctic'), earth, jan, 59, 11);
    expect(days.some((w) => w.condition === 'snow' || w.condition === 'blizzard')).toBe(true);
    expect(days.some((w) => w.condition === 'rain' || w.condition === 'drizzle' || w.condition === 'storm')).toBe(false);
    expect(days.some((w) => w.effects.some((e) => e.startsWith('Extreme cold')))).toBe(true);
  });

  it('southern hemisphere July is cold', () => {
    const south = climateFromTerrain('plains', -45, 0);
    const north = climateFromTerrain('plains', 45, 0);
    expect(south.julC).toBeLessThan(south.janC);
    expect(north.julC).toBeGreaterThan(north.janC);
    const jul = dayOf(earth, { year: 1492, month: 6, day: 1 });
    const mean = (c: ClimateSample) => weatherOutlook(c, earth, jul, 31, 5).reduce((s, w) => s + w.highC, 0) / 31;
    expect(mean(south)).toBeLessThan(mean(north) - 10);
  });

  it('climateFromTerrain is believable', () => {
    const desert = climateFromTerrain('desert', 25, 300);
    expect(desert.janRainMm + desert.julRainMm).toBeLessThan(20);
    const jungle = climateFromTerrain('jungle', 3, 100);
    expect(jungle.janC).toBeGreaterThan(20);
    expect(jungle.janRainMm).toBeGreaterThan(100);
    const peak = climateFromTerrain('mountains', 45, 3000);
    expect(peak.julC).toBeLessThan(climateFromTerrain('plains', 45, 0).julC - 15);
    const hot = climateFromTerrain('plains', 45, 0, { temperature: 20, rainfall: 0.5 });
    expect(hot.julC - climateFromTerrain('plains', 45, 0).julC).toBeCloseTo(6, 5);
    expect(climateFromTerrain('plains', null, 0).latitude).toBe(45);
    expect(climateFromTerrain('forest', 50, 0).source).toBe('terrain');
  });

  it('summary format and tomorrow', () => {
    const days = weatherOutlook(climatePreset('maritime'), earth, 0, 365, 2);
    for (const w of days) {
      expect(w.summary).toMatch(/^-?\d+°C, [a-z]/);
      expect(w.summary.startsWith(`${w.highC}°C, `)).toBe(true);
      if (w.windLabel === 'calm') expect(w.summary).not.toMatch(/ from the /);
      else expect(w.summary).toMatch(/ from the (north|south|east|west|north-east|north-west|south-east|south-west)$/);
      expect(w.tomorrow).toMatch(/tomorrow$/);
      expect(w.lowC).toBeLessThan(w.highC);
    }
    expect(days.some((w) => /light rain from the/.test(w.summary))).toBe(true);
    expect(days.some((w) => w.tomorrow === 'clearing tomorrow')).toBe(true);
    expect(days.some((w) => w.tomorrow === 'rain tomorrow')).toBe(true);
    expect(days.some((w) => w.effects.some((e) => e.startsWith('Strong wind')))).toBe(true);
    expect(weatherFor(climatePreset('maritime'), earth, 10, 2).tomorrow).toBe(days[10].tomorrow);
  });

  it('days persist: neighbours correlate more than far days', () => {
    const c = climatePreset('temperate');
    const n = 2000;
    const series: number[] = [];
    for (let i = 0; i < n + 30; i++) series.push(weatherFor(c, DEFAULT_CALENDAR, i, 9).highC);
    // remove the slow seasonal curve with a 31-day centred moving average
    const anom: number[] = [];
    for (let i = 15; i < series.length - 15; i++) {
      let s = 0;
      for (let k = -15; k <= 15; k++) s += series[i + k];
      anom.push(series[i] - s / 31);
    }
    const lag = (k: number) => corr(anom.slice(0, anom.length - k), anom.slice(k));
    expect(lag(1)).toBeGreaterThan(0.4);
    expect(lag(1)).toBeGreaterThan(lag(20) + 0.3);
    const wet = Array.from({ length: n }, (_, i) => weatherFor(c, DEFAULT_CALENDAR, i, 9)).map((w) => (wetKinds.has(w.condition) ? 1 : 0));
    const wlag = (k: number) => corr(wet.slice(0, n - k), wet.slice(k));
    expect(wlag(1)).toBeGreaterThan(wlag(15) + 0.2);
  });
});
