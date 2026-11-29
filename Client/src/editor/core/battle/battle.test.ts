import { describe, expect, it } from 'vitest';
import cases from './floorFilter.cases.json';
import { playerFloor, secretWallId } from './floorVisibility';
import { constrain45, snapDelta, snapPoint, snapPoints } from './snap';
import { sendGeometry } from './sendMath';
import { floorBattleData } from './toMapFloor';
import { createDocument, makeLayer } from '../document/createDocument';
import { docFloors, floorAmbient, layerFloor, normalizeDoor, normalizeLight, normalizeWall, offFloorLayerIds } from '../document/battle';
import { migrate } from '../document/migrate';
import type { GridSpec, MapProjectDoc } from '../document/types';
import { computeBackgroundFit, imagePointToStage } from '../../../utils/mapFit';
import { floorPivot, toVisualPoint } from '../../../utils/mapCanvasMath';

const grid = (over: Partial<GridSpec> = {}): GridSpec => ({ ...createDocument({ mode: 'battlemap', width: 4200, height: 2800 }).canvas.grid, ...over });

describe('grid snapping', () => {
  const g = grid();
  it('snaps to corners, edge midpoints, centres and any', () => {
    expect(snapPoint(150, 130, g, 'vertex')).toEqual({ x: 140, y: 140, snapped: true });
    expect(snapPoint(200, 135, g, 'edge')).toEqual({ x: 210, y: 140, snapped: true });
    expect(snapPoint(150, 130, g, 'centre')).toEqual({ x: 210, y: 70, snapped: true });
    expect(snapPoint(75, 66, g, 'any')).toEqual({ x: 70, y: 70, snapped: true });
  });
  it('respects the grid offset, a max distance and a non-square grid', () => {
    expect(snapPoint(150, 130, grid({ offsetX: 20, offsetY: -10 }), 'vertex')).toEqual({ x: 160, y: 130, snapped: true });
    expect(snapPoint(100, 100, g, 'vertex', 10)).toEqual({ x: 100, y: 100, snapped: false });
    expect(snapPoint(100, 100, grid({ kind: 'hex' }), 'vertex').snapped).toBe(false);
  });
  it('snaps point lists, drag deltas and 45 degree constraints', () => {
    expect(snapPoints([1, 2, 139, 281], g)).toEqual([0, 0, 140, 280]);
    expect(snapDelta(200, -60, g)).toEqual({ dx: 140, dy: -0 });
    expect(constrain45(0, 0, 100, 3)).toEqual({ x: 100, y: 0 });
    const d = constrain45(0, 0, 100, 90);
    expect(d.x).toBeCloseTo(d.y, 9);
  });
});

describe('send geometry: the grid-alignment proof', () => {
  // Every editor square edge must land on a play-map grid line (a stage multiple of grid_size),
  // at every rotation and flip, for any grid size, offset and image size.
  const sizes: Array<[number, number]> = [
    [4200, 2800],
    [8120, 8120],
    [2940, 5180],
  ];
  const rotations = [0, 90, 180, 270];
  for (const [W, H] of sizes)
    for (const gs of [18, 5, 50, 33])
      for (const off of [0, 37, -70]) {
        it(`${W}x${H}, grid ${gs}, offset ${off}`, () => {
          const gr = grid({ offsetX: off, offsetY: off / 2 });
          const geo = sendGeometry(W, H, gr, gs);
          const fit = computeBackgroundFit(geo.authoredStage.width, geo.authoredStage.height, W, H, geo.authoredStage.fitScale)!;
          for (let n = -1; n <= Math.ceil(W / 140) + 1; n++) {
            const ix = off + n * gr.pxPerSquare;
            const iy = off / 2 + n * gr.pxPerSquare;
            const p = imagePointToStage(ix, iy, fit);
            expect(Math.abs(p.x / gs - Math.round(p.x / gs))).toBeLessThan(1e-6);
            expect(Math.abs(p.y / gs - Math.round(p.y / gs))).toBeLessThan(1e-6);
            // Rotation/flip turn the grid and the wall together about the same pivot, so the wall
            // corner drawn on screen IS the grid crossing drawn on screen.
            const pivot = floorPivot(fit, geo.authoredStage.width, geo.authoredStage.height);
            const lattice = { x: Math.round(p.x / gs) * gs, y: Math.round(p.y / gs) * gs };
            for (const rotation of rotations)
              for (const flippedHorizontal of [false, true]) {
                const t = { pivot, rotation, flippedHorizontal };
                const a = toVisualPoint(p, t);
                const b = toVisualPoint(lattice, t);
                expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(1e-6);
              }
          }
          // The image itself sits inside the pinned stage with no letterbox beyond the offset shift.
          expect(fit.scale).toBeCloseTo(gs / 140, 12);
        });
      }
  it('clamps grid size into the play map range and honours an export scale', () => {
    expect(sendGeometry(1000, 1000, grid(), 2).gridSize).toBe(5);
    const g2 = sendGeometry(8400, 5600, grid(), 18, 2);
    expect(g2.pxPerSquare).toBe(280);
    expect(g2.authoredStage.fitScale).toBeCloseTo(18 / 280, 12);
  });
});

function battleDoc(): MapProjectDoc {
  const doc = createDocument({ mode: 'battlemap', width: 4200, height: 2800 });
  const layers = doc.groups.flatMap((g) => g.layers);
  const walls = layers.find((l) => l.kind === 'walls')!.id;
  const lights = layers.find((l) => l.kind === 'lights')!.id;
  const gmLights = { ...makeLayer('lights', 'Secret lights'), gmOnly: true };
  const offLights = { ...makeLayer('lights', 'Off'), visible: false };
  const cellarWalls = { ...makeLayer('walls', 'Cellar walls'), floor: 'f2' };
  const night = { ...makeLayer('filter', 'Night', { filter: 'night', strength: 0.8 }), opacity: 0.5 };
  doc.floors = [
    { id: 'f1', name: 'Ground' },
    { id: 'f2', name: 'Cellar' },
  ];
  doc.groups.find((g) => g.id === 'effects')!.layers.push(gmLights, offLights, night);
  doc.groups.find((g) => g.id === 'overlay')!.layers.push(cellarWalls);
  doc.walls = [
    { id: 'w1', layer: walls, points: [0, 0, 420, 0] },
    { id: 'w2', layer: walls, points: [420, 0, 420, 280], candidate: 'geometry' },
    { id: 'w3', layer: cellarWalls.id, points: [0, 0, 140, 0] },
  ];
  doc.doors = [{ id: 'd1', layer: walls, points: [420, 280, 420, 420], secret: true }];
  doc.lights = [
    { id: 'q1', layer: lights, x: 210, y: 210, bright: 20, dim: 40, colour: '#ffb35c', flicker: 'torch' },
    { id: 'q2', layer: gmLights.id, x: 70, y: 70, bright: 5, dim: 10, colour: '#ffffff' },
    { id: 'q3', layer: offLights.id, x: 70, y: 70, bright: 5, dim: 10, colour: '#ffffff' },
  ];
  return doc;
}

describe('document -> map floor', () => {
  it('copies the floor walls / doors (image px, editor fields stripped), visible lights, ambient', () => {
    const doc = battleDoc();
    const f1 = floorBattleData(doc, 'f1');
    expect(f1.walls).toEqual([
      { id: 'w1', points: [0, 0, 420, 0] },
      { id: 'w2', points: [420, 0, 420, 280] },
    ]);
    expect(f1.unreviewedWalls).toBe(1);
    expect(f1.doors).toEqual([{ id: 'd1', points: [420, 280, 420, 420], open: false, secret: true }]);
    expect(f1.lighting.lights.map((l) => [l.id, !!l.gmOnly])).toEqual([
      ['q1', false],
      ['q2', true],
    ]);
    expect(f1.lighting.ambient).toBeCloseTo(0.4, 9);
    const f2 = floorBattleData(doc, 'f2');
    expect(f2.walls.map((w) => w.id)).toEqual(['w3']);
    expect(f2.lighting).toEqual({ ambient: 0, lights: [] });
    expect(floorBattleData(doc, 'f1', 2).walls[0].points).toEqual([0, 0, 840, 0]);
  });
  it('floors: layer membership, the off-floor set, defaults for old documents', () => {
    const doc = battleDoc();
    const cellar = doc.groups.flatMap((g) => g.layers).find((l) => l.name === 'Cellar walls')!;
    expect(layerFloor(doc, cellar)).toBe('f2');
    expect(layerFloor(doc, { floor: 'gone' })).toBe('f1');
    expect(offFloorLayerIds(doc, 'f1')).toEqual([cellar.id]);
    expect(docFloors({})).toEqual([{ id: 'f1', name: 'Ground floor' }]);
    expect(floorAmbient(doc, 'f2')).toBe(0);
  });
});

describe('normalisers and migrate', () => {
  it('drops bad items, keeps good ones, omits defaults', () => {
    expect(normalizeWall({ id: 'w', layer: 'L', points: [0, 0, 1] })).toBeNull();
    expect(normalizeWall({ id: 'w', layer: 'L', points: [0, 0, 1, 1], candidate: 'nope' })).toEqual({ id: 'w', layer: 'L', points: [0, 0, 1, 1] });
    expect(normalizeDoor({ id: 'd', layer: 'L', points: [0, 0, 1, 1, 2, 2] })).toBeNull();
    expect(normalizeDoor({ id: 'd', layer: 'L', points: [0, 0, 1, 1], open: true, secret: 1 })).toEqual({ id: 'd', layer: 'L', points: [0, 0, 1, 1], open: true });
    expect(normalizeLight({ id: 'q', layer: 'L', x: 1, y: 2, bright: 30, dim: 10, flicker: 'none', intensity: 1 })).toEqual({ id: 'q', layer: 'L', x: 1, y: 2, bright: 30, dim: 30, colour: '#ffb35c' });
  });
  it('a Phase 7 battlemap survives migrate unchanged; floor ids on layers are kept', () => {
    const doc = battleDoc();
    const back = migrate(JSON.parse(JSON.stringify(doc)));
    expect(back.walls).toEqual(doc.walls);
    expect(back.doors).toEqual(doc.doors);
    expect(back.lights).toEqual(doc.lights);
    expect(back.floors).toEqual(doc.floors);
    expect(back.groups.flatMap((g) => g.layers).find((l) => l.name === 'Cellar walls')!.floor).toBe('f2');
  });
  it('an older document (untyped walls, no floors) opens', () => {
    const old = { ...createDocument({ mode: 'battlemap', width: 1000, height: 1000 }), walls: [{ id: 'legacy', points: [0, 0, 1, 1] }], lights: [42] } as unknown as Record<string, unknown>;
    delete old.floors;
    const back = migrate(old);
    expect(back.walls).toEqual([]);
    expect(back.lights).toEqual([]);
    expect(back.floors).toEqual([{ id: 'f1', name: 'Ground floor' }]);
    expect(docFloors(back)[0].id).toBe('f1');
  });
});

describe('floor player filter (shared cases with the server)', () => {
  for (const c of cases as Array<{ name: string; input: Record<string, unknown>; expected: unknown }>) {
    it(c.name, () => {
      const before = JSON.stringify(c.input);
      expect(playerFloor(c.input)).toEqual(c.expected);
      expect(JSON.stringify(c.input)).toBe(before);
    });
  }
  it('secret wall ids are stable, opaque and never start with the door prefix', () => {
    expect(secretWallId('dsecret1')).toBe('wc8c12666');
    expect(secretWallId('dsecret1')).toBe(secretWallId('dsecret1'));
    expect(secretWallId('dx')).not.toBe(secretWallId('dy'));
  });
});
