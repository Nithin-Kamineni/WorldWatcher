import { describe, expect, it } from 'vitest';
import { brushPressure } from './pressure';

describe('brushPressure (ED2a)', () => {
  it('a mouse is full pressure, whatever it reports', () => {
    expect(brushPressure({ pressure: 0.5, pointerType: 'mouse' })).toBe(1);
    expect(brushPressure({ pressure: 0, pointerType: 'mouse' })).toBe(1);
    // A synthetic / unknown device reporting the spec's button-down 0.5 is a mouse too.
    expect(brushPressure({ pressure: 0.5 })).toBe(1);
    expect(brushPressure({ pressure: 0.5, pointerType: 'touch' })).toBe(1);
  });

  it('no data is full pressure', () => {
    expect(brushPressure({ pressure: 0 })).toBe(1);
    expect(brushPressure({ pressure: Number.NaN, pointerType: 'pen' })).toBe(1);
  });

  it('a pen keeps its curve: x1.25, capped at 1 - including exactly 0.5', () => {
    expect(brushPressure({ pressure: 0.5, pointerType: 'pen' })).toBeCloseTo(0.625);
    expect(brushPressure({ pressure: 0.2, pointerType: 'pen' })).toBeCloseTo(0.25);
    expect(brushPressure({ pressure: 0.9, pointerType: 'pen' })).toBe(1);
    expect(brushPressure({ pressure: 0.4 })).toBeCloseTo(0.5);
  });
});
