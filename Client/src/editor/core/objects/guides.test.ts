import { describe, expect, it } from 'vitest';
import { NO_GUIDES, offsetGuides, snapToGuides, type GuideLine } from './guides';
import type { AABB } from './geometry';

/** Smart guides (Plan/11 UI4, D11): pure maths, so the whole rule is testable without a canvas. */

const box = (minX: number, minY: number, maxX: number, maxY: number): AABB => ({ minX, minY, maxX, maxY });
const CANVAS = { width: 1000, height: 600 };
const at = (lines: readonly GuideLine[], axis: 'x' | 'y') => lines.filter((l) => l.axis === axis).map((l) => l.at);

describe('snapToGuides', () => {
  it('pulls a near-miss onto a neighbour’s edges and draws every line it landed on', () => {
    const neighbour = box(300, 0, 400, 100);
    const r = snapToGuides(box(297, 200, 397, 300), [neighbour], null, 8);
    expect(r.dx).toBe(3);
    expect(r.dy).toBe(0);
    // Same width, so left, centre and right all line up at once - the DM sees all three.
    expect(at(r.lines, 'x').sort((a, b) => a - b)).toEqual([300, 350, 400]);
    // Each line covers both boxes.
    for (const l of r.lines) {
      expect(l.from).toBeLessThanOrEqual(0);
      expect(l.to).toBeGreaterThanOrEqual(300);
    }
  });

  it('draws only the line it snapped to when the boxes are different sizes', () => {
    const r = snapToGuides(box(297, 200, 340, 300), [box(300, 0, 400, 100)], null, 8);
    expect(r.dx).toBe(3);
    expect(at(r.lines, 'x')).toEqual([300]);
    expect(r.lines[0].kind).toBe('edge');
  });

  it('leaves a box alone when nothing is within the tolerance', () => {
    expect(snapToGuides(box(290, 200, 390, 300), [box(300, 0, 400, 100)], null, 5)).toEqual(NO_GUIDES);
  });

  it('prefers a centre to an equally near edge', () => {
    // The moved box's centre is 352: the neighbour's centre 350 and another's left edge 354 are
    // both 2 px away, and the centre wins.
    const r = snapToGuides(box(302, 200, 402, 300), [box(330, 0, 370, 100), box(354, 0, 460, 20)], null, 6);
    expect(r.dx).toBe(-2);
    expect(r.lines.find((l) => l.axis === 'x')?.kind).toBe('centre');
  });

  it('snaps both axes at once, each to its own nearest line', () => {
    const r = snapToGuides(box(298, 497, 398, 557), [box(300, 0, 400, 100), box(0, 500, 50, 560)], null, 6);
    expect(r.dx).toBe(2);
    expect(r.dy).toBe(3);
    expect(at(r.lines, 'x').length).toBeGreaterThan(0);
    expect(at(r.lines, 'y').length).toBeGreaterThan(0);
  });

  it('takes the canvas’s own edges and middle', () => {
    const r = snapToGuides(box(-2, 298, 98, 318), [], CANVAS, 6);
    expect(r.dx).toBe(2); // left edge -> x = 0
    expect(at(r.lines, 'x')).toEqual([0]);
    expect(r.lines[0].kind).toBe('canvas');
    const mid = snapToGuides(box(448, 10, 548, 40), [], CANVAS, 6);
    expect(mid.dx).toBe(2); // centre 498 -> the canvas middle, 500
    expect(at(mid.lines, 'x')).toEqual([500]);
  });

  it('prefers a real object to the canvas when both are equally near', () => {
    // The moved box's left edge is 498: the canvas middle (500) and a neighbour's left edge (500)
    // are both 2 px away, and the object wins the tie.
    const r = snapToGuides(box(498, 10, 530, 40), [box(500, 300, 540, 360)], CANVAS, 6);
    expect(r.dx).toBe(2);
    expect(r.lines.some((l) => l.kind === 'edge')).toBe(true);
  });

  it('is off with a zero or negative tolerance', () => {
    expect(snapToGuides(box(297, 200, 397, 300), [box(300, 0, 400, 100)], CANVAS, 0)).toEqual(NO_GUIDES);
  });

  it('takes the nearest of several candidates', () => {
    const r = snapToGuides(box(300, 200, 340, 300), [box(305, 0, 345, 50), box(302, 0, 342, 50)], null, 8);
    expect(r.dx).toBe(2);
  });

  it('offsetGuides shifts a line along both axes', () => {
    const lines: GuideLine[] = [
      { axis: 'x', at: 100, from: 0, to: 50, kind: 'edge' },
      { axis: 'y', at: 20, from: 5, to: 15, kind: 'canvas' },
    ];
    expect(offsetGuides(lines, 3, -4)).toEqual([
      { axis: 'x', at: 103, from: -4, to: 46, kind: 'edge' },
      { axis: 'y', at: 16, from: 8, to: 18, kind: 'canvas' },
    ]);
  });
});
