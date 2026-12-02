import { describe, expect, it } from 'vitest';
import {
  climateCaption,
  dateBarSubtitle,
  journeyDayText,
  moonLitPath,
  nextHour,
  parseWeekdays,
  seasonLatitude,
  seededMinute,
  timeOfMinute,
  weatherClimate,
  weatherOverrideFor,
  withDay,
} from './dateBar';
import { DEFAULT_CALENDAR, dayOf, defaultStartDay } from '../../../utils/worldCalendar';
import { climatePreset } from '../../../utils/weather';
import type { Journey, TableState } from '../../../types/tableTop';

const journey = (startDay: number, days: number): Journey =>
  ({
    projectId: 'p',
    route: [],
    pace: 'normal',
    startDay,
    rolls: {},
    plan: { pace: 'normal', km: 100, days, mix: [], dayList: Array.from({ length: days }, (_, i) => ({ index: i + 1 })), warnings: [], encounterCount: 0, seed: 1 },
  }) as unknown as Journey;

const state = (over: Partial<TableState> = {}): TableState => ({
  version: 1,
  minute: 0,
  party: null,
  journey: null,
  homeClimate: null,
  weatherSeed: 1,
  draftRoute: null,
  ...over,
});

describe('clock seeding', () => {
  it('starts on the calendar default day plus the old local clock', () => {
    const start = defaultStartDay(DEFAULT_CALENDAR);
    // Old bar said "Day 3 · 14:30" = 2 days + 14.5 h since day 1, 00:00.
    const local = 2 * 1440 + 14 * 60 + 30;
    const m = seededMinute(start, local);
    expect(Math.floor(m / 1440)).toBe(start + 2);
    expect(timeOfMinute(m)).toEqual({ time: '14:30', period: 'Afternoon' });
  });
  it('ignores a broken local clock', () => {
    expect(seededMinute(10, Number.NaN)).toBe(14400);
    expect(seededMinute(10, -5)).toBe(14400);
  });
});

describe('time helpers', () => {
  it('reads the time of day before the epoch', () => {
    expect(timeOfMinute(-60)).toEqual({ time: '23:00', period: 'Night' });
  });
  it('moves the date keeping the time of day', () => {
    expect(withDay(5 * 1440 + 500, 9)).toBe(9 * 1440 + 500);
    expect(withDay(-1440 + 500, 2)).toBe(2 * 1440 + 500);
  });
  it('skips to the next hour strictly after now', () => {
    expect(nextHour(1440 + 5 * 60, 6)).toBe(1440 + 6 * 60);
    expect(nextHour(1440 + 7 * 60, 6)).toBe(2 * 1440 + 6 * 60);
  });
});

describe('subtitle', () => {
  it('reads the season at the party, else home, else 45 N', () => {
    expect(seasonLatitude(null)).toBe(45);
    expect(seasonLatitude(state({ homeClimate: { ...climatePreset('temperate'), latitude: -30 } }))).toBe(-30);
    const party = { projectId: 'p', x: 0, y: 0, trail: [], revealedPoints: 0, climate: { ...climatePreset('desert'), latitude: 10 } };
    expect(seasonLatitude(state({ party, homeClimate: climatePreset('arctic') }))).toBe(10);
  });
  it('names the journey day only while a journey runs', () => {
    expect(journeyDayText(null, 5)).toBeNull();
    expect(journeyDayText(journey(100, 5), 102)).toBe('day 3 of the journey');
    expect(journeyDayText(journey(100, 5), 90)).toBe('day 1 of the journey');
    expect(journeyDayText(journey(100, 5), 140)).toBe('day 5 of the journey');
  });
  it('joins season and journey', () => {
    // 14 Highsun (month 6) at 45 N is late summer... or mid; just check the shape.
    const today = dayOf(DEFAULT_CALENDAR, { year: 1492, month: 6, day: 14 });
    const plain = dateBarSubtitle(DEFAULT_CALENDAR, state({ minute: today * 1440 }));
    expect(plain).toMatch(/summer$/i);
    const south = dateBarSubtitle(DEFAULT_CALENDAR, state({ minute: today * 1440, homeClimate: { ...climatePreset('temperate'), latitude: -40 } }));
    expect(south).toMatch(/winter$/i);
    const j = dateBarSubtitle(DEFAULT_CALENDAR, state({ minute: today * 1440 + 600, journey: journey(today - 2, 5) }));
    expect(j).toBe(`${plain} · day 3 of the journey`);
  });
});

describe('weather climate', () => {
  it('prefers the party, then home, then temperate', () => {
    expect(weatherClimate(null).source).toBe('default');
    expect(weatherClimate(state({ homeClimate: climatePreset('desert') })).climate.label).toBe('Desert');
    const party = { projectId: 'p', x: 0, y: 0, trail: [], revealedPoints: 0, climate: climatePreset('arctic') };
    expect(weatherClimate(state({ party, homeClimate: climatePreset('desert') })).source).toBe('party');
    expect(climateCaption(climatePreset('maritime'), 'party')).toBe("Climate: Maritime (from the party's position)");
    expect(climateCaption(climatePreset('maritime'), 'home')).toBe('Climate: Maritime (home climate)');
  });
  it('shows a DMG roll for its own day only', () => {
    expect(weatherOverrideFor({ weather: 'Fog', weatherDay: 12 }, 12)).toBe('Fog');
    expect(weatherOverrideFor({ weather: 'Fog', weatherDay: 12 }, 13)).toBeNull();
    expect(weatherOverrideFor({ weather: 'Fog', weatherDay: null }, 12)).toBeNull();
  });
});

describe('moonLitPath', () => {
  it('lights the right side waxing, the left waning, the whole disc at full', () => {
    expect(moonLitPath(0.25, 0.5)).toBe('M12 2 A10 10 0 0 1 12 22 A0 10 0 0 1 12 2Z');
    expect(moonLitPath(0.75, 0.5)).toBe('M12 2 A10 10 0 0 0 12 22 A0 10 0 0 0 12 2Z');
    expect(moonLitPath(0.5, 1)).toBe('M12 2 A10 10 0 0 0 12 22 A10 10 0 0 0 12 2Z');
    // Waxing crescent: terminator bulges right (sweep 0), gibbous bulges left (sweep 1).
    expect(moonLitPath(0.1, 0.1)).toMatch(/A8 10 0 0 0 12 2Z$/);
    expect(moonLitPath(0.4, 0.9)).toMatch(/A8 10 0 0 1 12 2Z$/);
  });
});

describe('parseWeekdays', () => {
  it('splits and trims', () => {
    expect(parseWeekdays(' Moonday, Tirsday ,, ')).toEqual(['Moonday', 'Tirsday']);
    expect(parseWeekdays('')).toEqual([]);
  });
});
