import { describe, expect, it } from 'vitest';
import { areaChipText, areaFromBounds } from './chatArea';

describe('chat area ("point at it", Plan 12 S1)', () => {
  it('pads a selection by 5 % of its long side (>= 8 px), clipped to the canvas, rounded', () => {
    const canvas = { width: 1000, height: 800 };
    expect(areaFromBounds({ x: 100, y: 100, width: 400, height: 200 }, 'the territory “Varn”', canvas)).toEqual({ x: 80, y: 80, width: 440, height: 240, label: 'the territory “Varn”' });
    // a point-like selection still gets an area; the canvas edge clips it
    expect(areaFromBounds({ x: 2, y: 795, width: 0, height: 0 }, 'x', canvas)).toEqual({ x: 0, y: 787, width: 10, height: 13, label: 'x' });
    expect(areaChipText({ x: 0, y: 0, width: 1, height: 1, label: '12 selected stamps' })).toBe('Area: 12 selected stamps');
  });
});
