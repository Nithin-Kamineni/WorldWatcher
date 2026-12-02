import { describe, expect, it } from 'vitest';
import {
  CALENDAR_PRESETS, DEFAULT_CALENDAR, addDays, dateOf, dayOf, defaultStartDay, formatDate, moonPhase, moonsFromCount, normalizeCalendar, seasonOf, yearLength,
} from './worldCalendar';

const earth = CALENDAR_PRESETS.find((p) => p.id === 'earthlike')!.calendar;

describe('worldCalendar', () => {
  it('default calendar: 12 x 30, Highsun, a 1492 start', () => {
    expect(yearLength(DEFAULT_CALENDAR)).toBe(360);
    expect(DEFAULT_CALENDAR.months.map((m) => m.name)).toContain('Highsun');
    const d = dayOf(DEFAULT_CALENDAR, { year: 1492, month: 6, day: 14 });
    expect(formatDate(DEFAULT_CALENDAR, d)).toBe('14 Highsun 1492');
    expect(dateOf(DEFAULT_CALENDAR, defaultStartDay(DEFAULT_CALENDAR))).toMatchObject({ year: 1492, day: 1 });
    expect(seasonOf(DEFAULT_CALENDAR, defaultStartDay(DEFAULT_CALENDAR)).season).toBe('spring');
  });

  it('round-trips every day, negative ones included', () => {
    for (const cal of CALENDAR_PRESETS.map((p) => p.calendar)) {
      for (let d = -800; d <= 800; d += 7) expect(dayOf(cal, dateOf(cal, d))).toBe(d);
    }
    expect(dateOf(DEFAULT_CALENDAR, -1)).toMatchObject({ year: 1489, month: 11, day: 30, dayOfYear: 359 });
    expect(dateOf(DEFAULT_CALENDAR, -1).weekday).toBe(6);
  });

  it('earth-like month lengths', () => {
    expect(yearLength(earth)).toBe(365);
    expect(dateOf(earth, 31 + 27)).toMatchObject({ month: 1, day: 28 });
    expect(dateOf(earth, 31 + 28)).toMatchObject({ month: 2, day: 1 });
    expect(dateOf(earth, 364)).toMatchObject({ month: 11, day: 31 });
  });

  it('clamps out-of-range dates', () => {
    expect(dayOf(earth, { year: 1490, month: 1, day: 31 })).toBe(31 + 27);
    expect(dayOf(earth, { year: 1490, month: 40, day: 1 })).toBe(365 - 31);
  });

  it('formats with weekday and era', () => {
    const cal = { ...DEFAULT_CALENDAR, era: 'AR' };
    expect(formatDate(cal, 0, { weekday: true })).toBe('Firstday, 1 Deepwinter 1490 AR');
    expect(formatDate(cal, 0, { era: false })).toBe('1 Deepwinter 1490');
  });

  it('seasons flip by hemisphere', () => {
    const july = dayOf(earth, { year: 1492, month: 6, day: 15 });
    expect(seasonOf(earth, july, 50).season).toBe('summer');
    expect(seasonOf(earth, july, -35).season).toBe('winter');
    const yule = dayOf(earth, { year: 1491, month: 11, day: 25 });
    expect(seasonOf(earth, yule, 50)).toMatchObject({ season: 'winter', label: 'Midwinter' });
    expect(seasonOf(earth, dayOf(earth, { year: 1492, month: 7, day: 1 }), 50).label).toBe('Late summer');
  });

  it('moon is full at fullAt and new half a cycle later', () => {
    const moon = DEFAULT_CALENDAR.moons[0];
    const full = moonPhase(moon, moon.fullAt);
    expect(full.name).toBe('Full moon');
    expect(full.illumination).toBeCloseTo(1, 5);
    const nw = moonPhase(moon, moon.fullAt + moon.cycleDays / 2);
    expect(nw.name).toBe('New moon');
    expect(nw.illumination).toBeCloseTo(0, 5);
    expect(moonPhase(moon, moon.fullAt - moon.cycleDays / 4).name).toBe('First quarter');
  });

  it('moonsFromCount: distinct and deterministic', () => {
    const m = moonsFromCount(4);
    expect(m).toHaveLength(4);
    expect(new Set(m.map((x) => x.name)).size).toBe(4);
    expect(new Set(m.map((x) => x.cycleDays)).size).toBe(4);
    expect(moonsFromCount(4)).toEqual(m);
    expect(moonsFromCount(0)).toEqual([]);
    expect(moonsFromCount(99)).toHaveLength(12);
  });

  it('normalizeCalendar repairs anything', () => {
    expect(normalizeCalendar(null)).toEqual(DEFAULT_CALENDAR);
    expect(normalizeCalendar('x').months).toHaveLength(12);
    const c = normalizeCalendar({
      months: [{ name: '  Rain ', days: 1000 }, { days: -3 }, null, ...Array.from({ length: 40 }, () => ({ name: 'X', days: 10 }))],
      weekdays: ['A', ''],
      moons: [{ name: 'M', cycleDays: 0.5 }],
      midwinterDay: -5,
      epochYear: 'nope',
    });
    expect(c.months[0]).toEqual({ name: 'Rain', days: 400 });
    expect(c.months[1]).toEqual({ name: 'Month 2', days: 1 });
    expect(c.months.length).toBeLessThanOrEqual(24);
    expect(c.weekdays).toEqual(['A', 'Day 2']);
    expect(c.moons[0].cycleDays).toBeGreaterThan(1);
    expect(c.midwinterDay).toBeGreaterThanOrEqual(0);
    expect(c.epochYear).toBe(1490);
    expect(normalizeCalendar({ months: [] }).months).toHaveLength(12);
    expect(normalizeCalendar(earth)).toEqual(earth);
  });

  it('addDays', () => {
    expect(addDays(10, 5)).toBe(15);
  });
});
