import { describe, expect, it } from 'vitest';
import { buildInterior } from '../city/interior';
import { BUILDING_USES } from '../city/types';
import { buildBuilding, CELLAR_NAME, STOREY_NAMES } from './building';
import { battleMapSquares, BUILDING_DEFAULTS } from './settings';
import type { BattleFloorPlan, BattleLayout, BuildingSettings } from './types';

function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

type Seg = [number, number, number, number];
const segsOf = (f: BattleFloorPlan): Seg[] => {
  const out: Seg[] = [];
  for (const w of f.walls) for (let i = 0; i + 3 < w.length; i += 2) out.push([w[i], w[i + 1], w[i + 2], w[i + 3]]);
  return out;
};
const onSeg = (px: number, py: number, [ax, ay, bx, by]: Seg) =>
  Math.abs((bx - ax) * (py - ay) - (by - ay) * (px - ax)) < 1e-9 && px >= Math.min(ax, bx) - 1e-9 && px <= Math.max(ax, bx) + 1e-9 && py >= Math.min(ay, by) - 1e-9 && py <= Math.max(ay, by) + 1e-9;

/** Doors: both ends on a wall, the opening itself free of walls. */
function checkDoors(f: BattleFloorPlan) {
  const segs = segsOf(f);
  for (const d of f.doors) {
    const [x1, y1, x2, y2] = d.points;
    expect(segs.some((s) => onSeg(x1, y1, s))).toBe(true);
    expect(segs.some((s) => onSeg(x2, y2, s))).toBe(true);
    for (let k = 1; k < 8; k++) expect(segs.some((s) => onSeg(x1 + ((x2 - x1) * k) / 8, y1 + ((y2 - y1) * k) / 8, s))).toBe(false);
  }
}

/** Rooms = the room areas; flood from the room holding (x, y) through non-secret doors. */
function reachable(f: BattleFloorPlan, x: number, y: number): number {
  const rooms = f.areas.filter((a) => /^r\d+$/.test(a.ref)).map((a) => a as Required<Pick<typeof a, 'x' | 'y' | 'w' | 'h'>>);
  const at = (px: number, py: number) => rooms.findIndex((r) => px > r.x && px < r.x + r.w && py > r.y && py < r.y + r.h);
  const start = at(x, y);
  expect(start).toBeGreaterThanOrEqual(0);
  const seen = new Set([start]);
  const q = [start];
  while (q.length) {
    const i = q.shift() as number;
    for (const d of f.doors) {
      if (d.secret) continue;
      const [x1, y1, x2, y2] = d.points;
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const [a, b] = y1 === y2 ? [at(mx, my - 0.5), at(mx, my + 0.5)] : [at(mx - 0.5, my), at(mx + 0.5, my)];
      const o = a === i ? b : b === i ? a : -1;
      if (o >= 0 && !seen.has(o)) {
        seen.add(o);
        q.push(o);
      }
    }
  }
  return seen.size;
}

function check(L: BattleLayout, s: BuildingSettings) {
  expect([L.mapW, L.mapH]).toEqual(battleMapSquares('building', s));
  const it = buildInterior({ seed: s.seed, use: s.use, widthSq: s.widthSq, heightSq: s.heightSq, doorSide: s.doorSide, margin: s.margin });
  // Floor order: ground, upper storeys, cellar last; ids in array order.
  const want = [...STOREY_NAMES.slice(0, s.storeys), ...(s.cellar ? [CELLAR_NAME] : [])];
  expect(L.floors.map((f) => f.name)).toEqual(want);
  expect(L.floors.map((f) => f.id)).toEqual(want.map((_, i) => `f${i + 1}`));
  // Ground floor == the S12 interior.
  const g = L.floors[0];
  expect(g.areas.filter((a) => /^r\d+$/.test(a.ref)).map((a) => ({ ref: a.ref, name: a.name, x: a.x, y: a.y, w: a.w, h: a.h, floor: a.material }))).toEqual(it.rooms);
  expect(g.walls).toEqual(it.walls);
  expect(g.doors.map((d) => d.points)).toEqual(it.doors.map((d) => d.points));
  expect(g.areas.some((a) => a.ref === 'street')).toBe(s.margin > 0);
  const stairs = L.floors.map((f) => f.notes.find((n) => n.kind === 'stairs'));
  for (const f of L.floors) {
    checkDoors(f);
    for (const p of [...f.notes, ...f.lights, ...f.labels]) expect(p.x >= 0 && p.x <= L.mapW && p.y >= 0 && p.y <= L.mapH).toBe(true);
    // Same rectangles on every floor.
    expect(f.areas.filter((a) => /^r\d+$/.test(a.ref)).map((a) => [a.x, a.y, a.w, a.h])).toEqual(it.rooms.map((r) => [r.x, r.y, r.w, r.h]));
    // Every room reachable: ground from the front door's room, others from the stairs.
    const front = g.notes.find((n) => n.text === 'Front door');
    expect(front).toBeDefined();
    const start = f === g ? front! : stairs[L.floors.indexOf(f)]!;
    const sx = f === g ? (it.doors[0].points[0] + it.doors[0].points[2]) / 2 : start.x;
    const sy = f === g ? (it.doors[0].points[1] + it.doors[0].points[3]) / 2 : start.y;
    // Step from the front door's midpoint half a square into the footprint.
    const o0 = it.outline;
    const horiz = it.doors[0].points[1] === it.doors[0].points[3];
    const ix = f === g && !horiz ? sx + (sx === o0.x ? 0.5 : -0.5) : sx;
    const iy = f === g && horiz ? sy + (sy === o0.y ? 0.5 : -0.5) : sy;
    expect(reachable(f, ix, iy)).toBe(it.rooms.length);
    if (f !== g) {
      // No exterior doors off the ground floor: the outer wall is unbroken.
      const o = it.outline;
      let outer = 0;
      for (const sg of segsOf(f)) {
        const onEdge = (sg[1] === sg[3] && (sg[1] === o.y || sg[1] === o.y + o.h)) || (sg[0] === sg[2] && (sg[0] === o.x || sg[0] === o.x + o.w));
        if (onEdge) outer += Math.abs(sg[2] - sg[0]) + Math.abs(sg[3] - sg[1]);
      }
      expect(outer).toBe(2 * (o.w + o.h));
      expect(f.doors.length).toBe(it.doors.filter((d) => !d.exterior).length);
    }
  }
  // Stairs at the same spot on every floor (when there is more than one).
  if (L.floors.length > 1) for (const n of stairs) expect([n?.x, n?.y]).toEqual([stairs[0]?.x, stairs[0]?.y]);
  if (s.cellar) expect(L.floors[L.floors.length - 1].areas.filter((a) => /^r\d+$/.test(a.ref)).every((a) => a.material === 'flagstone')).toBe(true);
}

const INN: BuildingSettings = { ...BUILDING_DEFAULTS, seed: 1234, widthSq: 18, heightSq: 14, storeys: 3, cellar: true };

describe('buildBuilding', () => {
  it('golden inn', () => {
    const L = buildBuilding(INN);
    check(L, INN);
    expect(L.floors[1].labels.some((l) => l.text.startsWith('Guest room'))).toBe(true);
    expect(fnv(JSON.stringify(L))).toBe('7de413d6');
  });

  it('is deterministic', () => {
    expect(JSON.stringify(buildBuilding(INN))).toBe(JSON.stringify(buildBuilding({ ...INN })));
  });

  it('every use, size, side, storeys and cellar', () => {
    for (const use of BUILDING_USES)
      for (const [w, h] of [[4, 4], [9, 7], [14, 10], [30, 22]] as const)
        for (const doorSide of ['n', 'e', 's', 'w'] as const)
          for (const [storeys, cellar] of [[1, false], [2, true], [4, false]] as const) {
            const s: BuildingSettings = { seed: 77, use, widthSq: w, heightSq: h, doorSide, storeys, cellar, margin: w === 4 ? 0 : 2 };
            const t0 = performance.now();
            const L = buildBuilding(s);
            expect(performance.now() - t0).toBeLessThan(100);
            check(L, s);
          }
  });

  it('renames rooms by storey and keeps the stairs', () => {
    const keep = buildBuilding({ seed: 3, use: 'keep', widthSq: 20, heightSq: 16, storeys: 3, cellar: true, doorSide: 's', margin: 2 });
    const names = keep.floors.map((f) => f.labels.map((l) => l.text));
    expect(names[0]).toContain('Stairs');
    for (const list of names) expect(list).toContain('Stairs');
    expect(names[1].some((n) => n.startsWith('Barracks') || n === 'Mess hall')).toBe(true);
    expect(names[2]).toContain("Lord's chamber");
    expect(names[3]).toContain('Dungeon');
    // One storey, no cellar: one floor, no stairs.
    const one = buildBuilding({ ...INN, storeys: 1, cellar: false });
    expect(one.floors.length).toBe(1);
    expect(one.floors[0].notes.some((n) => n.kind === 'stairs')).toBe(false);
  });
});
