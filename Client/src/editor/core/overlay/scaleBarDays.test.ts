import { describe, expect, it } from 'vitest';
import { normalizeOverlay, type ScaleBarItem } from '../document/overlays';
import { daysKmPerPx, formatDays, MAX_DAY_TICKS, normalizeDaysPace, scaleBarDays } from './scaleBarDays';
import { scaleBarLabels } from './scaleBar';

const bar = (extra: Partial<ScaleBarItem> = {}): ScaleBarItem => normalizeOverlay({ id: 'o1', layer: 'L', kind: 'scaleBar', x: 100, y: 500, segments: 4, segmentUnits: 12, ...extra }) as ScaleBarItem;

describe('scale bar in days (Plan 12 S10 R12)', () => {
  it('normalises daysPace: keeps a valid one, drops junk, omits when off', () => {
    expect(bar({ daysPace: 'boat' }).daysPace).toBe('boat');
    expect('daysPace' in bar()).toBe(false);
    expect('daysPace' in bar({ daysPace: 'teleport' as never })).toBe(false);
    expect(normalizeDaysPace('fast')).toBe('fast');
    expect(normalizeDaysPace(3)).toBeUndefined();
  });

  it('needs a real scale', () => {
    expect(daysKmPerPx({ perPixel: 2, unit: 'km' })).toBe(2);
    expect(daysKmPerPx({ perPixel: 1, unit: 'mi' })).toBeCloseTo(1.609344, 6);
    expect(daysKmPerPx({ perPixel: 5, unit: 'ft' })).toBeNull();
    expect(daysKmPerPx({ perPixel: 5, unit: 'ft', equirect: true, canvasWidth: 4003 })).toBeCloseTo(10, 6);
    expect(scaleBarDays(bar({ daysPace: 'normal' }), { perPixel: 5, unit: 'ft' })).toBeNull();
    expect(scaleBarDays(bar(), { perPixel: 1, unit: 'mi' })).toBeNull();
  });

  it('48 mi at normal pace = 2 days with two ticks', () => {
    const d = scaleBarDays(bar({ daysPace: 'normal' }), { perPixel: 0.1, unit: 'mi' })!;
    expect(d.days).toBeCloseTo(2, 6);
    expect(d.text).toBe('≈ 2 days on foot (normal)');
    expect(d.ticks.map((t) => Math.round(t))).toEqual([240, 480]);
  });

  it('short bars read as a fraction of a day, long ones drop the ticks', () => {
    const short = scaleBarDays(bar({ daysPace: 'normal', segmentUnits: 2.4 }), { perPixel: 1, unit: 'mi' })!;
    expect(short.text).toBe('≈ 0.4 days on foot (normal)');
    expect(short.ticks).toEqual([]);
    const long = scaleBarDays(bar({ daysPace: 'slow', segmentUnits: 100 }), { perPixel: 1, unit: 'mi' })!;
    expect(long.days).toBeGreaterThan(MAX_DAY_TICKS);
    expect(long.ticks).toEqual([]);
    expect(long.text).toBe('≈ 22 days on foot (slow)');
  });

  it('formats days', () => {
    expect(formatDays(1)).toBe('1 day');
    expect(formatDays(2.46)).toBe('2.5 days');
    expect(formatDays(0.01)).toBe('< 0.1 days');
    expect(formatDays(1234.4)).toBe('1,234 days');
  });

  it('adds the caption label under the bar, in the bar font and colour', () => {
    const ctx = { perPixel: 0.1, unit: 'mi' as const };
    const plain = scaleBarLabels(bar(), ctx);
    const withDays = scaleBarLabels(bar({ daysPace: 'mounted' }), ctx);
    expect(withDays.length).toBe(plain.length + 1);
    const cap = withDays.find((l) => l.id === 'o1:days')!;
    expect(cap.text).toBe('≈ 1.6 days mounted');
    expect(cap.y).toBeGreaterThan(500);
    expect(cap.font).toBe(plain[0].font);
    expect(cap.colour).toBe(plain[0].colour);
  });
});
