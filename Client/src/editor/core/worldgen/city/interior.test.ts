import { describe, expect, it } from 'vitest';
import { buildInterior } from './interior';
import { BUILDING_USES, type InteriorResult, type InteriorSettings } from './types';

function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const INN: InteriorSettings = { seed: 1234, use: 'inn', widthSq: 18, heightSq: 14, doorSide: 's' };
const SIZES: [number, number][] = [[4, 4], [8, 6], [14, 10], [30, 20]];
const SIDES = ['n', 'e', 's', 'w'] as const;

type Seg = [number, number, number, number];

/** Collinear overlap of positive length between two axis-aligned segments. */
function overlaps(a: Seg, b: Seg): boolean {
  const aH = a[1] === a[3];
  const bH = b[1] === b[3];
  if (aH !== bH) return false;
  if (aH) {
    if (a[1] !== b[1]) return false;
    const lo = Math.max(Math.min(a[0], a[2]), Math.min(b[0], b[2]));
    const hi = Math.min(Math.max(a[0], a[2]), Math.max(b[0], b[2]));
    return hi - lo > 1e-9;
  }
  if (a[0] !== b[0]) return false;
  const lo = Math.max(Math.min(a[1], a[3]), Math.min(b[1], b[3]));
  const hi = Math.min(Math.max(a[1], a[3]), Math.max(b[1], b[3]));
  return hi - lo > 1e-9;
}

/** Rooms on either side of a door segment (indices). */
function roomsAt(res: InteriorResult, d: Seg): number[] {
  const mx = (d[0] + d[2]) / 2;
  const my = (d[1] + d[3]) / 2;
  const probes: [number, number][] = d[1] === d[3] ? [[mx, my - 0.5], [mx, my + 0.5]] : [[mx - 0.5, my], [mx + 0.5, my]];
  return probes.map(([px, py]) => res.rooms.findIndex((r) => px > r.x && px < r.x + r.w && py > r.y && py < r.y + r.h));
}

function check(res: InteriorResult) {
  const { outline, rooms, doors, walls, lights } = res;
  // Rooms tile the footprint.
  expect(rooms.reduce((s, r) => s + r.w * r.h, 0)).toBe(outline.w * outline.h);
  for (const r of rooms) {
    expect(r.w).toBeGreaterThanOrEqual(Math.min(3, outline.w));
    expect(r.x).toBeGreaterThanOrEqual(outline.x);
    expect(r.y).toBeGreaterThanOrEqual(outline.y);
    expect(r.x + r.w).toBeLessThanOrEqual(outline.x + outline.w);
    expect(r.y + r.h).toBeLessThanOrEqual(outline.y + outline.h);
  }
  for (let i = 0; i < rooms.length; i++)
    for (let j = i + 1; j < rooms.length; j++) {
      const a = rooms[i];
      const b = rooms[j];
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      expect(ox > 0 && oy > 0).toBe(false);
    }
  // Exactly one front door, exterior, on doorSide.
  const o = outline;
  const onSide = (d: Seg, side: string) => {
    if (side === 'n') return d[1] === o.y && d[3] === o.y;
    if (side === 's') return d[1] === o.y + o.h && d[3] === o.y + o.h;
    if (side === 'w') return d[0] === o.x && d[2] === o.x;
    return d[0] === o.x + o.w && d[2] === o.x + o.w;
  };
  const front = doors.filter((d) => d.exterior && onSide(d.points, res.settings.doorSide));
  expect(front.length).toBe(1);
  // Every door spans one square; secret doors at most one.
  for (const d of doors) expect(Math.abs(d.points[2] - d.points[0]) + Math.abs(d.points[3] - d.points[1])).toBe(1);
  expect(doors.filter((d) => d.secret).length).toBeLessThanOrEqual(1);
  // Reachability: BFS from the front door's room through interior doors.
  const start = roomsAt(res, front[0].points).find((i) => i >= 0) as number;
  expect(start).toBeGreaterThanOrEqual(0);
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length > 0) {
    const i = queue.shift() as number;
    for (const d of doors) {
      if (d.exterior) continue;
      const [a, b] = roomsAt(res, d.points);
      expect(a).toBeGreaterThanOrEqual(0);
      expect(b).toBeGreaterThanOrEqual(0);
      const other = a === i ? b : b === i ? a : -1;
      if (other >= 0 && !seen.has(other)) {
        seen.add(other);
        queue.push(other);
      }
    }
  }
  expect(seen.size).toBe(rooms.length);
  // No wall over a door span; walls are axis-aligned and inside the outline.
  for (const w of walls) {
    expect(w.length).toBeGreaterThanOrEqual(4);
    for (let k = 0; k + 3 < w.length; k += 2) {
      const seg: Seg = [w[k], w[k + 1], w[k + 2], w[k + 3]];
      expect(seg[0] === seg[2] || seg[1] === seg[3]).toBe(true);
      for (const d of doors) expect(overlaps(seg, d.points)).toBe(false);
    }
  }
  // Walls cover the whole outline perimeter except the exterior doors.
  const perimeter = 2 * (o.w + o.h);
  let outerLen = 0;
  for (const w of walls)
    for (let k = 0; k + 3 < w.length; k += 2) {
      const seg: Seg = [w[k], w[k + 1], w[k + 2], w[k + 3]];
      if (['n', 's', 'e', 'w'].some((s) => onSide(seg, s))) outerLen += Math.abs(seg[2] - seg[0]) + Math.abs(seg[3] - seg[1]);
    }
  expect(outerLen).toBe(perimeter - doors.filter((d) => d.exterior).length);
  // Every room lit, every light strictly inside a room.
  for (const l of lights) expect(rooms.some((r) => l.x > r.x && l.x < r.x + r.w && l.y > r.y && l.y < r.y + r.h)).toBe(true);
  for (const r of rooms) expect(lights.some((l) => l.x > r.x && l.x < r.x + r.w && l.y > r.y && l.y < r.y + r.h)).toBe(true);
  expect(res.labels.length).toBe(rooms.length);
  expect(res.mapW).toBe(o.w + 2 * o.x);
}

describe('buildInterior', () => {
  it('golden inn', () => {
    const res = buildInterior(INN);
    check(res);
    expect(res.rooms.map((r) => r.name)).toContain('Common room');
    expect(res.rooms.map((r) => r.name)).toContain('Kitchen');
    expect(fnv(JSON.stringify(res))).toBe('c5c18af6');
  });

  it('is deterministic', () => {
    expect(JSON.stringify(buildInterior(INN))).toBe(JSON.stringify(buildInterior({ ...INN })));
  });

  it('builds every use at every size and side', () => {
    for (const use of BUILDING_USES)
      for (const [w, h] of SIZES)
        for (const doorSide of SIDES)
          for (const seed of [1, 77, 90210]) check(buildInterior({ seed, use, widthSq: w, heightSq: h, doorSide }));
  });

  it('clamps the footprint and honours the margin', () => {
    const res = buildInterior({ seed: 3, use: 'house', widthSq: 2, heightSq: 99, doorSide: 'n', margin: 3 });
    expect(res.outline).toEqual({ x: 3, y: 3, w: 4, h: 40 });
    expect(res.mapW).toBe(10);
    expect(res.mapH).toBe(46);
    check(res);
  });

  it('names rooms by use', () => {
    const temple = buildInterior({ seed: 5, use: 'temple', widthSq: 14, heightSq: 20, doorSide: 's' });
    expect(temple.rooms.some((r) => r.name === 'Nave' && r.floor === 'flagstone')).toBe(true);
    const farm = buildInterior({ seed: 5, use: 'farm', widthSq: 14, heightSq: 10, doorSide: 'w' });
    expect(farm.rooms.find((r) => r.name === 'Byre')?.floor).toBe('dirt');
    const stall = buildInterior({ seed: 5, use: 'stall', widthSq: 6, heightSq: 4, doorSide: 'e' });
    expect(stall.rooms.length).toBe(1);
  });

  it('different seeds differ', () => {
    const a = JSON.stringify(buildInterior(INN));
    const b = JSON.stringify(buildInterior({ ...INN, seed: 4321 }));
    expect(a).not.toBe(b);
  });
});
