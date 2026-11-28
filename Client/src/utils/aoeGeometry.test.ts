import { describe, expect, it } from 'vitest';
import type { AoEShape } from '../types/shape';
import {
  isPointInShape,
  resizeHandlePoint,
  resizeShapeTo,
  shapeSizeFeet,
  snapLength,
  snapShapeSize,
  snapToIntersection,
  tokensInsideShape,
} from './aoeGeometry';

const shape = (s: Partial<AoEShape> & Pick<AoEShape, 'type'>): AoEShape => ({
  id: 's',
  x: 0,
  y: 0,
  radius: 0,
  rotation: 0,
  color: '#f00',
  ...s,
});

describe('isPointInShape', () => {
  it('circle: inside the radius, plus the margin', () => {
    const c = shape({ type: 'circle', radius: 100 });
    expect(isPointInShape(c, 70, 70)).toBe(true);
    expect(isPointInShape(c, 101, 0)).toBe(false);
    expect(isPointInShape(c, 101, 0, 5)).toBe(true);
  });

  it('cone: within the length and the 53 degree sweep from its rotation', () => {
    // Facing +x: rotation is the start edge, so the cone spans -26.5..26.5 deg.
    const cone = shape({ type: 'cone', radius: 100, rotation: -26.5 });
    expect(isPointInShape(cone, 50, 0)).toBe(true);
    expect(isPointInShape(cone, 50, 40)).toBe(false); // ~38.7 deg off-axis
    expect(isPointInShape(cone, -50, 0)).toBe(false);
    expect(isPointInShape(cone, 120, 0)).toBe(false);
    // Just past the edge is in once a margin is allowed.
    expect(isPointInShape(cone, 50, 30, 8)).toBe(true);
  });

  it('square/rectangle: handles negative width and height', () => {
    const r = shape({ type: 'rectangle', x: 100, y: 100, width: -50, height: -20 });
    expect(isPointInShape(r, 60, 90)).toBe(true);
    expect(isPointInShape(r, 40, 90)).toBe(false);
  });

  it('line: within half its stroke of the segment', () => {
    const l = shape({ type: 'line', x: 0, y: 0, points: [0, 0, 100, 0], strokeWidth: 10 });
    expect(isPointInShape(l, 50, 4)).toBe(true);
    expect(isPointInShape(l, 50, 8)).toBe(false);
    expect(isPointInShape(l, 50, 8, 5)).toBe(true);
    expect(isPointInShape(l, 120, 0)).toBe(false);
  });
});

describe('tokensInsideShape', () => {
  it('counts a token whose centre is within the area widened by a quarter of its size', () => {
    const fireball = shape({ type: 'circle', x: 0, y: 0, radius: 100 });
    const tokens = [
      { id: 'in', x: 50, y: 0, size: 60 },
      { id: 'edge', x: 110, y: 0, size: 60 }, // 10px out, margin 15
      { id: 'out', x: 130, y: 0, size: 60 },
    ];
    expect(tokensInsideShape(fireball, tokens).map((t) => t.id)).toEqual(['in', 'edge']);
  });

  it('never targets with a freehand marker', () => {
    expect(tokensInsideShape(shape({ type: 'freehand', points: [0, 0, 10, 10] }), [{ id: 'a', x: 0, y: 0, size: 10 }])).toEqual([]);
  });
});

describe('snapping and readouts', () => {
  it('snaps lengths to whole squares, at least one', () => {
    expect(snapLength(130, 50)).toBe(150);
    expect(snapLength(10, 50)).toBe(50);
    expect(snapLength(-130, 50)).toBe(-150);
    expect(snapToIntersection({ x: 74, y: 26 }, 50)).toEqual({ x: 50, y: 50 });
  });

  it('snaps a draft size per shape type', () => {
    expect(snapShapeSize(shape({ type: 'circle', radius: 190 }), 50).radius).toBe(200);
    const sq = snapShapeSize(shape({ type: 'square', width: -70, height: -40 }), 50);
    expect([sq.width, sq.height]).toEqual([-50, -50]);
    const line = snapShapeSize(shape({ type: 'line', points: [0, 0, 0, 290] }), 50);
    expect(line.points).toEqual([0, 0, 0, 300]);
  });

  it('reports sizes in feet at 5 ft per square', () => {
    expect(shapeSizeFeet(shape({ type: 'circle', radius: 200 }), 50)).toBe('20 ft radius');
    expect(shapeSizeFeet(shape({ type: 'cone', radius: 150 }), 50)).toBe('15 ft cone');
    expect(shapeSizeFeet(shape({ type: 'line', points: [0, 0, 300, 400] }), 50)).toBe('50 ft line');
    expect(shapeSizeFeet(shape({ type: 'circle', radius: 200 }), 0)).toBe('');
  });

  it('round-trips the resize handle', () => {
    const cone = shape({ type: 'cone', x: 10, y: 10, radius: 100, rotation: 30 });
    const handle = resizeHandlePoint(cone);
    const back = resizeShapeTo(cone, handle, 50, false);
    expect(back.radius).toBeCloseTo(100);
    expect(back.rotation).toBeCloseTo(30);
    const rect = resizeShapeTo(shape({ type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }), { x: 120, y: 70 }, 50, true);
    expect([rect.width, rect.height]).toEqual([100, 50]);
  });
});
