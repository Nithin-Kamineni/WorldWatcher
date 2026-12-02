import { describe, expect, it } from 'vitest';
import { journeyDayIndex, normalizeFlatPoints, normalizeTableState, routeBetween, seedOf } from './tableState';

const plan = {
  pace: 'normal',
  km: 60,
  days: 2,
  mix: [{ terrain: 'road', share: 1 }],
  dayList: [
    { index: 1, from: { x: 0, y: 0 }, to: { x: 50, y: 0 }, km: 30, mix: [], text: 'Road', danger: 0.1, encounter: false, env: ['env:grassland'] },
    { index: 2, from: { x: 50, y: 0 }, to: { x: 100, y: 0 }, km: 30, mix: [], text: 'Road', danger: 0.5, encounter: true, env: [] },
  ],
  warnings: [],
  encounterCount: 1,
  seed: 7,
};

describe('normalizeTableState', () => {
  it('fills a missing record with defaults and never throws', () => {
    for (const raw of [null, undefined, 3, 'x', [], {}]) {
      const s = normalizeTableState(raw, 1000, 'camp');
      expect(s.version).toBe(1);
      expect(s.minute).toBe(1000);
      expect(s.party).toBeNull();
      expect(s.journey).toBeNull();
      expect(s.homeClimate).toBeNull();
      expect(s.draftRoute).toBeNull();
      expect(s.weatherSeed).toBe(seedOf('camp'));
    }
  });

  it('keeps good fields and drops broken ones', () => {
    const s = normalizeTableState(
      {
        minute: 5000.7,
        weatherSeed: 42,
        party: { projectId: 'p1', x: 10, y: 20, trail: [1, 2, 'bad', 4, 10] },
        homeClimate: { janC: 0, julC: 20, janRainMm: 50, julRainMm: 40, latitude: 120 },
        journey: { projectId: 'p1', route: [0, 0, 100, 0], pace: 'warp', startDay: 3, plan, rolls: { 2: 'Bandits', x: 'no', 3: 7 } },
        draftRoute: { projectId: 'p1', route: [0, 0, 5], pace: 'fast' },
      },
      0,
    );
    expect(s.minute).toBe(5000);
    expect(s.weatherSeed).toBe(42);
    expect(s.party).toMatchObject({ projectId: 'p1', x: 10, y: 20, revealedPoints: 0, climate: null });
    expect(s.party!.trail).toEqual([1, 2]);
    expect(s.homeClimate!.latitude).toBe(90);
    expect(s.homeClimate!.source).toBe('preset');
    expect(s.journey!.pace).toBe('normal');
    expect(s.journey!.plan.days).toBe(2);
    expect(s.journey!.rolls).toEqual({ 2: 'Bandits' });
    expect(s.draftRoute).toEqual({ projectId: 'p1', route: [0, 0], pace: 'fast' });
  });

  it('drops a journey without a usable plan or route', () => {
    expect(normalizeTableState({ journey: { projectId: 'p', route: [0, 0, 1, 1], startDay: 0, plan: { dayList: [] } } }, 0).journey).toBeNull();
    expect(normalizeTableState({ journey: { projectId: 'p', route: [0, 0], startDay: 0, plan } }, 0).journey).toBeNull();
  });

  it('a party with no trail starts one where it stands', () => {
    expect(normalizeTableState({ party: { projectId: 'p', x: 3, y: 4 } }, 0).party!.trail).toEqual([3, 4]);
  });
});

describe('journey helpers', () => {
  it('counts journey days from the start day', () => {
    const j = normalizeTableState({ journey: { projectId: 'p', route: [0, 0, 100, 0], startDay: 10, plan } }, 0).journey;
    expect(journeyDayIndex(j, 10)).toBe(1);
    expect(journeyDayIndex(j, 12)).toBe(3);
    expect(journeyDayIndex(null, 12)).toBeNull();
  });

  it('routeBetween returns the vertices passed, then the end', () => {
    const route = [0, 0, 10, 0, 20, 0, 30, 0];
    expect(routeBetween(route, { x: 5, y: 0 }, { x: 25, y: 0 })).toEqual([10, 0, 20, 0, 25, 0]);
    expect(routeBetween(route, { x: 0, y: 0 }, { x: 3, y: 0 })).toEqual([3, 0]);
  });

  it('normalizeFlatPoints keeps only finite pairs', () => {
    expect(normalizeFlatPoints([1, 2, NaN, 4, 5, 6, 7])).toEqual([1, 2, 5, 6]);
    expect(normalizeFlatPoints('x')).toEqual([]);
  });
});
