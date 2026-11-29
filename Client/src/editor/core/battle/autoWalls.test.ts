import { describe, expect, it } from 'vitest';
import { createDocument } from '../document/createDocument';
import { normalizePath, normalizeShape, pathBlocksSight, shapeBlocksSight, type PathItem, type ShapeItem } from '../document/vector';
import type { EditorAssetInfo } from '../assets/types';
import { floorEdges } from './floorEdges';
import { geometryWallLines, isWallAsset, stampWallLine } from './autoWalls';
import { isClosedWall } from './walls';

const grid = createDocument({ mode: 'battlemap', width: 2800, height: 2100 }).canvas.grid; // 140 px

/** A floor painted on [x0, x1) x [y0, y1). */
const rectFloor = (x0: number, y0: number, x1: number, y1: number) => (x: number, y: number) => (x >= x0 && x < x1 && y >= y0 && y < y1 ? 255 : 0);

const asset = (over: Partial<EditorAssetInfo>): EditorAssetInfo => ({
  id: 'a',
  source: 'wonderdraft',
  sourceKind: 'wonderdraft',
  kind: 'stamp',
  pack: null,
  set: null,
  category: null,
  name: 'x',
  tags: [],
  width: 280,
  height: 40,
  anchorX: 0.5,
  anchorY: 0.5,
  defaultScale: 1,
  paintable: false,
  customColours: 0,
  drawMode: null,
  image: { kind: 'single', url: '' },
  mask: null,
  isFavorite: false,
  thumbUrl: '',
  ...over,
});

describe('blocks sight', () => {
  it('defaults on for wall / cliff styles and borders, stores only the difference', () => {
    const wall = normalizePath({ id: 'p', layer: 'L', points: [0, 0, 10, 0], style: 'wall', colour: '#ffffff', width: 10, blocksSight: true })!;
    expect(wall.blocksSight).toBeUndefined();
    expect(pathBlocksSight(wall)).toBe(true);
    const road = normalizePath({ id: 'p', layer: 'L', points: [0, 0, 10, 0], style: 'road', colour: '#ffffff', width: 10, blocksSight: true })!;
    expect(road.blocksSight).toBe(true);
    expect(pathBlocksSight({ style: 'cliff' })).toBe(true);
    expect(pathBlocksSight({ style: 'cliff', blocksSight: false })).toBe(false);
    const s = normalizeShape({ id: 's', layer: 'L', kind: 'polygon', points: [0, 0, 10, 0, 10, 10], fill: {}, border: { style: 'wall', colour: '#000000', width: 4 } })!;
    expect(shapeBlocksSight(s)).toBe(true);
    expect(shapeBlocksSight({ border: null })).toBe(false);
  });
});

describe('floor edges', () => {
  it('traces a painted room as one closed polyline on its edge', () => {
    const edges = floorEdges([rectFloor(280, 140, 980, 700)], 2800, 2100, { step: 17.5 });
    expect(edges).toHaveLength(1);
    const e = edges[0];
    expect(isClosedWall(e)).toBe(true);
    for (let i = 0; i < e.length; i += 2) {
      const onX = Math.abs(e[i] - 280) < 18 || Math.abs(e[i] - 980) < 18;
      const onY = Math.abs(e[i + 1] - 140) < 18 || Math.abs(e[i + 1] - 700) < 18;
      expect(onX || onY).toBe(true);
    }
    // Simplified: a rectangle, not one point per sample.
    expect(e.length / 2).toBeLessThan(16);
  });
  it('ignores an unpainted, a fully painted and a speck-only floor; the union of slots counts', () => {
    expect(floorEdges([() => 0], 1000, 1000, { step: 20 })).toEqual([]);
    expect(floorEdges([() => 255], 1000, 1000, { step: 20 })).toEqual([]);
    expect(floorEdges([rectFloor(100, 100, 120, 120)], 1000, 1000, { step: 20 })).toEqual([]);
    const two = floorEdges([rectFloor(0, 0, 500, 1000), rectFloor(500, 0, 700, 1000)], 1000, 1000, { step: 20 });
    // One floor (the union): its only interior edge is x = 700 (the rest is the canvas edge).
    const xs = two.flatMap((pl) => pl.filter((_, i) => i % 2 === 0));
    expect(xs.every((x) => Math.abs(x - 700) < 21)).toBe(true);
  });
});

describe('geometry wall lines', () => {
  const path = (style: PathItem['style'], extra: Partial<PathItem> = {}): PathItem => ({ id: style, layer: 'L', points: [140, 140, 700, 140], style, colour: '#ffffff', width: 40, sharp: true, ...extra });
  it('takes sight-blocking paths and shapes, wall stamps and floor edges; snaps floor corners to the grid', () => {
    const shape: ShapeItem = { id: 's', layer: 'L', kind: 'polygon', points: [1400, 140, 1680, 140, 1680, 420], fill: { material: null, colour: '#888888', opacity: 1 }, border: { style: 'cliff', colour: '#000000', width: 10 } };
    const wallStamp = asset({ category: 'Walls' });
    const lines = geometryWallLines({
      paths: [path('wall'), path('road'), path('cobble', { id: 'c', blocksSight: true })],
      shapes: [shape],
      stamps: [
        { obj: { id: 'o1', asset: 'a', x: 2100, y: 1400 }, asset: wallStamp },
        { obj: { id: 'o2', asset: 'b', x: 2100, y: 1700 }, asset: asset({ category: 'Trees' }) },
      ],
      floors: [[rectFloor(280, 840, 980, 1400)]],
      width: 2800,
      height: 2100,
      grid,
    });
    // wall path, cobble path (marked), the shape, the wall stamp, the floor edge.
    expect(lines).toHaveLength(5);
    expect(lines[0]).toEqual([140, 140, 700, 140]);
    expect(isClosedWall(lines[2])).toBe(true);
    expect(lines[3]).toEqual([1960, 1400, 2240, 1400]);
    const floor = lines[4];
    for (let i = 0; i < floor.length; i += 2) {
      expect([280, 350, 420, 490, 560, 630, 700, 770, 840, 910, 980]).toContain(floor[i]);
    }
  });
  it('knows wall stamps and their long axis', () => {
    expect(isWallAsset(asset({ name: 'Stone wall corner' }))).toBe(true);
    expect(isWallAsset(asset({ tags: ['fence'] }))).toBe(true);
    expect(isWallAsset(asset({ name: 'Wallflower vase' }))).toBe(false);
    const vertical = stampWallLine({ id: 'o', asset: 'a', x: 0, y: 0, rot: Math.PI / 2 }, asset({}))!;
    expect(vertical[0]).toBeCloseTo(0, 6);
    expect(Math.abs(vertical[3] - vertical[1])).toBeCloseTo(280, 6);
  });
});
