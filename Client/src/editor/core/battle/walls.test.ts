import { describe, expect, it } from 'vitest';
import { createDocument } from '../document/createDocument';
import type { WallItem } from '../document/battle';
import {
  cutDoorFromWall,
  cutDoorFromWalls,
  dedupeWalls,
  doorOnWall,
  hitVertex,
  insertVertex,
  isClosedWall,
  joinWalls,
  moveVertex,
  nearestWallEnd,
  rectRoom,
  removeVertex,
  segmentToDoor,
  snapWallPoint,
  splitAtPoint,
  splitAtVertex,
} from './walls';

const grid = createDocument({ mode: 'battlemap', width: 4200, height: 2800 }).canvas.grid; // 140 px squares
const ROOM = [0, 0, 700, 0, 700, 420, 0, 420, 0, 0];

describe('wall snapping', () => {
  it('snaps to wall ends first, then square corners, edge midpoints on request, nothing with Alt', () => {
    const walls = [{ points: [10, 10, 300, 10] }];
    expect(snapWallPoint(14, 12, { grid, walls, endTol: 8 })).toEqual({ x: 10, y: 10, to: 'wall' });
    expect(snapWallPoint(150, 130, { grid, walls, endTol: 8 })).toEqual({ x: 140, y: 140, to: 'grid' });
    expect(snapWallPoint(200, 135, { grid, walls, endTol: 8, target: 'edge' })).toEqual({ x: 210, y: 140, to: 'grid' });
    expect(snapWallPoint(150, 130, { grid, walls, endTol: 8 }, true)).toEqual({ x: 150, y: 130, to: null });
    expect(snapWallPoint(150, 130, { grid: { ...grid, kind: 'none' }, walls: [], endTol: 8 }).to).toBeNull();
  });
  it('makes a closed rectangle room', () => {
    expect(rectRoom(280, 140, 0, 0)).toEqual([0, 0, 280, 0, 280, 140, 0, 140, 0, 0]);
    expect(isClosedWall(rectRoom(0, 0, 280, 140)!)).toBe(true);
    expect(rectRoom(0, 0, 0, 140)).toBeNull();
  });
});

describe('vertex edits', () => {
  it('moves a room corner and its closing copy together', () => {
    const m = moveVertex(ROOM, 0, 5, 6);
    expect(m.slice(0, 2)).toEqual([5, 6]);
    expect(m.slice(-2)).toEqual([5, 6]);
  });
  it('inserts, removes and hit-tests vertices', () => {
    expect(insertVertex([0, 0, 100, 0], 0, 50, 0)).toEqual([0, 0, 50, 0, 100, 0]);
    expect(removeVertex([0, 0, 50, 0, 100, 0], 1)).toEqual([0, 0, 100, 0]);
    expect(removeVertex([0, 0, 100, 0], 0)).toBeNull();
    // A room keeps closing after a corner goes; a triangle opens.
    const r = removeVertex(ROOM, 2)!;
    expect(isClosedWall(r)).toBe(true);
    expect(r.length).toBe(ROOM.length - 2);
    expect(isClosedWall(removeVertex([0, 0, 100, 0, 0, 100, 0, 0], 1)!)).toBe(false);
    expect(hitVertex(ROOM, 698, 3, 5)).toBe(1);
    expect(hitVertex(ROOM, 1, 1, 5)).toBe(0); // the closing copy reports as vertex 0
  });
  it('splits open walls in two and opens rooms', () => {
    expect(splitAtVertex([0, 0, 100, 0, 200, 0], 1)).toEqual([
      [0, 0, 100, 0],
      [100, 0, 200, 0],
    ]);
    expect(splitAtVertex([0, 0, 100, 0], 0)).toBeNull();
    const opened = splitAtVertex(ROOM, 2)!;
    expect(opened).toHaveLength(1);
    expect(opened[0].slice(0, 2)).toEqual([700, 420]);
    expect(opened[0].slice(-2)).toEqual([700, 420]);
    expect(splitAtPoint([0, 0, 200, 0], 50, 3)).toEqual([
      [0, 0, 50, 0],
      [50, 0, 200, 0],
    ]);
  });
  it('joins walls at matching ends and finds the nearest open end', () => {
    expect(joinWalls([0, 0, 100, 0], 'end', [100, 0, 100, 100], 'start')).toEqual([0, 0, 100, 0, 100, 100]);
    expect(joinWalls([0, 0, 100, 0], 'start', [0, 50, 0, 0], 'end')).toEqual([100, 0, 0, 0, 0, 50]);
    const walls = [
      { id: 'a', points: [0, 0, 100, 0] },
      { id: 'b', points: [105, 2, 200, 0] },
      { id: 'room', points: ROOM },
    ];
    expect(nearestWallEnd(walls, 101, 0, 10, 'a')).toMatchObject({ id: 'b', end: 'start' });
  });
});

describe('doors', () => {
  it('drops a one-square door on a wall, centred on the nearest edge midpoint, kept on the segment', () => {
    // Clicking at x = 190 on a horizontal wall along a grid line: centre snaps to 210 (a midpoint).
    expect(doorOnWall([0, 140, 700, 140], 190, 150, grid, 140)).toEqual([140, 140, 280, 140]);
    // Near the wall's end it slides back onto the segment.
    expect(doorOnWall([0, 140, 700, 140], 690, 140, grid, 140)).toEqual([560, 140, 700, 140]);
    // A wall shorter than half a door gets none.
    expect(doorOnWall([0, 0, 60, 0], 30, 0, grid, 140)).toBeNull();
  });
  it('cuts the door out of an open wall and out of a room (which opens into ONE wall)', () => {
    expect(cutDoorFromWall([0, 0, 700, 0], [140, 0, 280, 0], 0.5)).toEqual([
      [0, 0, 140, 0],
      [280, 0, 700, 0],
    ]);
    const room = cutDoorFromWall(ROOM, [280, 0, 420, 0], 0.5);
    expect(room).toHaveLength(1);
    expect(room[0].slice(0, 2)).toEqual([420, 0]);
    expect(room[0].slice(-2)).toEqual([280, 0]);
    // Not collinear: untouched.
    expect(cutDoorFromWall([0, 0, 700, 0], [140, 10, 280, 10], 0.5)).toEqual([[0, 0, 700, 0]]);
    // A door covering the whole wall swallows it.
    expect(cutDoorFromWall([140, 0, 280, 0], [140, 0, 280, 0], 0.5)).toEqual([]);
  });
  it('cuts across every wall it lies on, keeping ids and the candidate flag', () => {
    let n = 0;
    const walls: WallItem[] = [
      { id: 'w1', layer: 'L', points: [0, 0, 700, 0], candidate: 'geometry' },
      { id: 'w2', layer: 'L', points: [0, 500, 700, 500] },
      { id: 'w3', layer: 'L', points: [140, 0, 280, 0] },
    ];
    const cut = cutDoorFromWalls(walls, [140, 0, 280, 0], 0.5, () => `new${++n}`);
    expect(cut.remove).toEqual(['w3']);
    expect(cut.put.map((w) => [w.id, w.candidate])).toEqual([
      ['w1', 'geometry'],
      ['new1', 'geometry'],
    ]);
  });
  it('turns a segment into a door', () => {
    const r = segmentToDoor([0, 0, 140, 0, 280, 0, 280, 140], 1)!;
    expect(r.door).toEqual([140, 0, 280, 0]);
    expect(r.pieces).toEqual([
      [0, 0, 140, 0],
      [280, 0, 280, 140],
    ]);
  });
});

describe('dedupe', () => {
  it('drops segments that are already walls, keeps the rest as runs', () => {
    const existing = [[0, 0, 700, 0]];
    const out = dedupeWalls(
      [
        [0, 1, 700, 1, 700, 420],
        [0, 0, 700, 0],
      ],
      existing,
      3,
    );
    expect(out).toEqual([[700, 1, 700, 420]]);
    // Duplicates inside the new batch collapse too, and short runs go.
    expect(dedupeWalls([[0, 0, 0, 300], [0, 0, 0, 300], [5, 5, 6, 6]], [], 2, 10)).toEqual([[0, 0, 0, 300]]);
  });
});
