import { describe, expect, it } from 'vitest';
import { orderMapsForRun, runOnMapPath, runOnMapTarget } from './runOnMap';

const maps = [
  { id: 'a', name: 'Alpha', updated_at: '2026-11-01T00:00:00Z' },
  { id: 'b', name: 'Bravo', updated_at: '2026-11-20T00:00:00Z' },
  { id: 'c', name: 'Charlie', updated_at: '2026-11-10T00:00:00Z' },
];

describe('orderMapsForRun', () => {
  it('orders by most recently updated', () => {
    expect(orderMapsForRun(maps).map((m) => m.id)).toEqual(['b', 'c', 'a']);
  });
  it('puts the last opened map first when it is in the list', () => {
    expect(orderMapsForRun(maps, 'a').map((m) => m.id)).toEqual(['a', 'b', 'c']);
    expect(orderMapsForRun(maps, 'elsewhere').map((m) => m.id)).toEqual(['b', 'c', 'a']);
  });
  it('does not mutate its input', () => {
    orderMapsForRun(maps);
    expect(maps.map((m) => m.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('runOnMapPath', () => {
  it('builds the map URL with the encounter queued', () => {
    expect(runOnMapPath('w', 'c', 'm', 'e 1')).toBe('/w/w/c/c/maps/m?runEncounter=e%201');
  });
});

describe('runOnMapTarget (PM2)', () => {
  it('navigates when no Map pane is live', () => {
    expect(runOnMapTarget(null)).toBe('page');
    expect(runOnMapTarget(undefined, 'm1')).toBe('page');
  });
  it('runs in the live pane on a plain click', () => {
    expect(runOnMapTarget('m1')).toBe('pane');
  });
  it('runs in the pane when the pane map is picked, navigates for any other map', () => {
    expect(runOnMapTarget('m1', 'm1')).toBe('pane');
    expect(runOnMapTarget('m1', 'm2')).toBe('page');
  });
});
