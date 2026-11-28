import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SESSION_BAR_RECORD,
  advanceClock,
  formatClock,
  formatRemaining,
  nextTimeOfDay,
  normalizeSessionBarRecord,
  previousSessionNote,
  rollWeather,
} from './sessionClock';

describe('normalizeSessionBarRecord', () => {
  it('fills a missing or older record with defaults', () => {
    expect(normalizeSessionBarRecord(undefined)).toEqual(DEFAULT_SESSION_BAR_RECORD);
    expect(normalizeSessionBarRecord(null)).toEqual(DEFAULT_SESSION_BAR_RECORD);
    // An older record that only knew the clock.
    expect(normalizeSessionBarRecord({ clockMinutes: 1500 })).toEqual({ ...DEFAULT_SESSION_BAR_RECORD, clockMinutes: 1500 });
  });

  it('repairs garbage rather than passing it through', () => {
    expect(normalizeSessionBarRecord({ clockMinutes: -5, weather: '  ', timerEndsAt: 'soon', timerMinutes: 0 })).toEqual(DEFAULT_SESSION_BAR_RECORD);
    expect(normalizeSessionBarRecord({ clockMinutes: Number.NaN }).clockMinutes).toBe(DEFAULT_SESSION_BAR_RECORD.clockMinutes);
  });
});

describe('clock', () => {
  it('formats day, time and period', () => {
    expect(formatClock(0)).toEqual({ day: 1, time: '00:00', period: 'Night' });
    expect(formatClock(8 * 60)).toEqual({ day: 1, time: '08:00', period: 'Morning' });
    expect(formatClock(24 * 60 + 14 * 60 + 5)).toEqual({ day: 2, time: '14:05', period: 'Afternoon' });
  });

  it('never runs back past the start', () => {
    expect(advanceClock(30, -60)).toBe(0);
    expect(advanceClock(30, 60)).toBe(90);
  });

  it('skips to the next occurrence of an hour', () => {
    expect(nextTimeOfDay(5 * 60, 6)).toBe(6 * 60);
    expect(nextTimeOfDay(7 * 60, 6)).toBe(24 * 60 + 6 * 60);
  });
});

describe('rollWeather', () => {
  it('reads the DMG table from the d20s', () => {
    expect(rollWeather(() => 0)).toBe('Normal for the season · no wind · no rain or snow');
    expect(rollWeather(() => 0.999)).toBe('40°F hotter than usual · strong wind · heavy rain or snow');
  });
});

describe('formatRemaining', () => {
  it('counts down in m:ss and never goes negative', () => {
    expect(formatRemaining(65_000)).toBe('1:05');
    expect(formatRemaining(3_600_000 + 1000)).toBe('1:00:01');
    expect(formatRemaining(-10)).toBe('0:00');
  });
});

describe('previousSessionNote', () => {
  const note = (id: string, kind: string | null, createdAt: number, updatedAt = createdAt) => ({ id, kind, createdAt, updatedAt });
  it('is the session note made just before the current one', () => {
    const notes = [note('a', 'session_prep', 1), note('b', 'session_prep', 5), note('n', 'narrative', 6), note('cur', 'session_prep', 9), note('later', 'session_prep', 12)];
    expect(previousSessionNote(notes, notes[3])?.id).toBe('b');
  });
  it('falls back to the most recently edited other session note, or null', () => {
    const cur = note('cur', 'session_prep', 1);
    expect(previousSessionNote([cur, note('x', 'session_prep', 3, 4), note('y', 'session_prep', 2, 8)], cur)?.id).toBe('y');
    expect(previousSessionNote([cur], cur)).toBeNull();
  });
});
