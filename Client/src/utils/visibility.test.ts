import { describe, expect, it } from 'vitest';
import type { DoorSegment, WallSegment } from '../types/fog';
import { computeVisibilityPolygon, sightBlockingSegments, wallsToSegments } from './visibility';

/** Even-odd ray cast over a flat [x,y,...] ring. */
function inside(poly: number[], x: number, y: number): boolean {
  let hit = false;
  const n = poly.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const xi = poly[i * 2];
    const yi = poly[i * 2 + 1];
    const xj = poly[j * 2];
    const yj = poly[j * 2 + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

const wall = (id: string, ...points: number[]): WallSegment => ({ id, points });
const door = (open: boolean, ...points: number[]): DoorSegment => ({ id: 'd', points, open });

describe('computeVisibilityPolygon', () => {
  it('with no walls sees everything within range and nothing beyond it', () => {
    const poly = computeVisibilityPolygon(500, 500, 100, []);
    expect(poly.length).toBeGreaterThanOrEqual(2 * 100); // ~120-gon approximating the circle
    for (const [x, y] of [[500, 500], [590, 500], [500, 410], [440, 560], [570, 430]]) {
      expect(inside(poly, x, y), `(${x},${y}) should be visible`).toBe(true);
    }
    for (const [x, y] of [[610, 500], [500, 390], [580, 580]]) {
      expect(inside(poly, x, y), `(${x},${y}) is out of range`).toBe(false);
    }
    // every vertex sits on the sight circle
    for (let i = 0; i < poly.length; i += 2) {
      expect(Math.hypot(poly[i] - 500, poly[i + 1] - 500)).toBeCloseTo(100, 6);
    }
  });

  it('a wall between the viewer and a point hides it, but not what is beside the wall', () => {
    const segs = wallsToSegments([wall('w', 550, 450, 550, 550)]); // vertical wall 50px to the right
    const poly = computeVisibilityPolygon(500, 500, 200, segs);
    expect(inside(poly, 530, 500)).toBe(true); // in front of the wall
    expect(inside(poly, 600, 500)).toBe(false); // directly behind it
    expect(inside(poly, 650, 520)).toBe(false); // in its shadow
    expect(inside(poly, 600, 620)).toBe(true); // past the end of the wall: vision spills round
    expect(inside(poly, 400, 500)).toBe(true); // the other way entirely
  });

  it('a room fully enclosed by walls sees only the room', () => {
    const room = wall('room', 400, 400, 600, 400, 600, 600, 400, 600, 400, 400);
    const poly = computeVisibilityPolygon(500, 500, 1000, wallsToSegments([room]));
    expect(inside(poly, 590, 590)).toBe(true);
    expect(inside(poly, 410, 410)).toBe(true);
    expect(inside(poly, 650, 500)).toBe(false);
    expect(inside(poly, 500, 300)).toBe(false);
    for (let i = 0; i < poly.length; i += 2) {
      expect(poly[i]).toBeGreaterThanOrEqual(400 - 1e-6);
      expect(poly[i]).toBeLessThanOrEqual(600 + 1e-6);
    }
  });

  it('walls out of range do not matter', () => {
    const far = wallsToSegments([wall('far', 900, 0, 900, 1000)]);
    expect(computeVisibilityPolygon(100, 100, 50, far)).toEqual(computeVisibilityPolygon(100, 100, 50, []));
  });

  it.each([0, -5, Number.NaN])('returns an empty polygon for a non-positive radius (%s)', (r) => {
    expect(computeVisibilityPolygon(0, 0, r, [])).toEqual([]);
  });
});

describe('sightBlockingSegments', () => {
  const walls = [wall('w', 0, 0, 100, 0)];

  it('a closed door blocks sight like a wall', () => {
    const segs = sightBlockingSegments(walls, [door(false, 550, 450, 550, 550)]);
    expect(segs).toHaveLength(2);
    const poly = computeVisibilityPolygon(500, 500, 200, segs);
    expect(inside(poly, 600, 500)).toBe(false);
  });

  it('an open door blocks nothing', () => {
    const segs = sightBlockingSegments(walls, [door(true, 550, 450, 550, 550)]);
    expect(segs).toEqual(wallsToSegments(walls));
    const poly = computeVisibilityPolygon(500, 500, 200, segs);
    expect(inside(poly, 600, 500)).toBe(true);
  });
});

describe('wallsToSegments', () => {
  it('explodes polylines into segments and drops zero-length ones', () => {
    expect(wallsToSegments([wall('a', 0, 0, 10, 0, 10, 0, 10, 10), wall('b', 5, 5)])).toEqual([
      { x1: 0, y1: 0, x2: 10, y2: 0 },
      { x1: 10, y1: 0, x2: 10, y2: 10 },
    ]);
  });
});
