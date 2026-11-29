import { describe, expect, it } from 'vitest';
import { defaultGrid } from '../document/createDocument';
import type { GridSpec } from '../document/types';
import { formatAreaResult, formatDistance, formatNumber, intervalTicks, measureArea, measureDistance, polylineLengthPx } from './measure';

const atlas = { name: 'mi' as const, perPixel: 0.5 };
const battle = { name: 'ft' as const, perPixel: 5 / 140 };
const sq140: GridSpec = defaultGrid('battlemap', 140, 5);

describe('measure distance', () => {
  it('sums polyline legs in px and converts to map units', () => {
    const pts = [0, 0, 300, 400, 300, 0];
    expect(polylineLengthPx(pts)).toBe(900);
    expect(polylineLengthPx(pts, true)).toBe(1200);
    const r = measureDistance(pts, atlas);
    expect(r.px).toBe(900);
    expect(r.units).toBe(450);
    expect(r.unitName).toBe('mi');
    expect(r.squares).toBeNull();
    expect(formatDistance(r)).toBe('450 mi');
    expect(polylineLengthPx([5, 5])).toBe(0);
  });

  it('battlemap: feet, squares and grid cells (5e diagonals)', () => {
    // 7 squares right, 2 down (diagonal-ish): Euclidean feet, 5e cells = 7.
    const pts = [70, 70, 70 + 7 * 140, 70 + 2 * 140];
    const r = measureDistance(pts, battle, sq140);
    expect(r.squares).toBeCloseTo(Math.hypot(7, 2), 9);
    expect(r.feet).toBeCloseTo(Math.hypot(7, 2) * 5, 9);
    expect(r.units).toBeCloseTo(r.feet!, 9);
    expect(r.cells).toBe(7);
    expect(formatDistance(measureDistance([0, 70, 140 * 7, 70], battle, sq140), true)).toBe('35 ft · 7 sq');
  });

  it('a hex grid counts hex steps', () => {
    const g: GridSpec = { ...sq140, kind: 'hex', hexOrientation: 'pointed', pxPerSquare: 100, offsetX: 0, offsetY: 0 };
    const R = 100 / Math.sqrt(3);
    // Centre of hex (0,0) to five hexes right.
    const r = measureDistance([50, R, 550, R], { name: 'ft', perPixel: 0.05 }, g);
    expect(r.cells).toBe(5);
    expect(r.squares).toBeCloseTo(5, 9);
  });

  it('no grid when the grid is none', () => {
    const r = measureDistance([0, 0, 10, 0], atlas, defaultGrid('atlas'));
    expect(r.squares).toBeNull();
    expect(r.cells).toBeNull();
  });
});

describe('measure area', () => {
  it('closes the polygon and converts px² to units²', () => {
    const square = [0, 0, 200, 0, 200, 100, 0, 100];
    const a = measureArea(square, atlas);
    expect(a.px2).toBe(20000);
    expect(a.units2).toBe(5000);
    expect(formatAreaResult(a)).toBe('5,000 mi²');
    expect(measureArea([0, 0, 1, 1], atlas).px2).toBe(0);
  });

  it('counts grid cells covered', () => {
    const a = measureArea([0, 0, 280, 0, 280, 280, 0, 280], battle, sq140);
    expect(a.squares).toBeCloseTo(4, 9);
    expect(a.units2).toBeCloseTo(100, 9); // 10 ft x 10 ft
  });
});

describe('interval ticks', () => {
  it('places ticks every interval along the path, across legs', () => {
    // 1 unit = 2 px (perPixel 0.5); interval 50 units = 100 px.
    const t = intervalTicks([0, 0, 250, 0, 250, 150], 50, 0.5);
    expect(t).toEqual([100, 0, 200, 0, 250, 50, 250, 150]);
  });

  it('closed adds the closing leg; off for interval 0; capped', () => {
    expect(intervalTicks([0, 0, 100, 0, 100, 100], 50, 1, true).length / 2).toBe(Math.floor((200 + Math.SQRT2 * 100) / 50));
    expect(intervalTicks([0, 0, 100, 0], 0, 1)).toEqual([]);
    expect(intervalTicks([0, 0, 1e6, 0], 1, 1, false, 10).length).toBe(20);
  });
});

describe('formatting', () => {
  it('rounds sensibly', () => {
    expect(formatNumber(1234.567)).toBe('1,235');
    expect(formatNumber(12.345)).toBe('12.3');
    expect(formatNumber(1.2345)).toBe('1.23');
  });
});
