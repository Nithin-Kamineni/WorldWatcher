import { describe, expect, it } from 'vitest';
import {
  cellAt,
  cellCentre,
  cellCorners,
  cellDistance,
  cellLabel,
  distanceToGridLine,
  gridCellName,
  gridNudge,
  gridSegments,
  gridShaderParams,
  hexRadius,
  nearestCellCentre,
  nearestVertex,
  snapToGrid,
  type GridGeom,
} from './grid';
import { cellName } from '../document/grid';

const square = (px = 100, ox = 0, oy = 0): GridGeom => ({ kind: 'square', pxPerSquare: px, hexOrientation: 'flat', offsetX: ox, offsetY: oy });
const hex = (o: 'flat' | 'pointed', px = 100, ox = 0, oy = 0): GridGeom => ({ kind: 'hex', pxPerSquare: px, hexOrientation: o, offsetX: ox, offsetY: oy });
const close = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};

describe('square grid', () => {
  it('maps points to cells and back, with offsets', () => {
    const g = square(100, 10, 20);
    expect(cellAt(g, 10, 20)).toEqual({ col: 0, row: 0 });
    expect(cellAt(g, 109.9, 119.9)).toEqual({ col: 0, row: 0 });
    expect(cellAt(g, 110, 120)).toEqual({ col: 1, row: 1 });
    expect(cellAt(g, 5, 5)).toEqual({ col: -1, row: -1 });
    close(cellCentre(g, { col: 2, row: 3 }), { x: 260, y: 370 });
    close(nearestCellCentre(g, 251, 333)!, { x: 260, y: 370 });
  });

  it('nearest vertex, snapping (centre / vertex / half cells) and tolerance', () => {
    const g = square(100);
    close(nearestVertex(g, 140, 260)!, { x: 100, y: 300 });
    expect(snapToGrid(g, 140, 260, 'centre')).toMatchObject({ x: 150, y: 250, snapped: true });
    expect(snapToGrid(g, 140, 260, 'vertex')).toMatchObject({ x: 100, y: 300, snapped: true });
    // 'any' on squares = half-cell snapping (centres, corners, edge midpoints).
    expect(snapToGrid(g, 140, 260, 'any')).toMatchObject({ x: 150, y: 250 });
    expect(snapToGrid(g, 120, 260, 'any')).toMatchObject({ x: 100, y: 250 });
    expect(snapToGrid(g, 120, 260, 'centre', 5)).toMatchObject({ x: 120, y: 260, snapped: false });
    expect(snapToGrid(null, 1, 2)).toEqual({ x: 1, y: 2, snapped: false });
    expect(snapToGrid({ ...g, kind: 'none' }, 1, 2).snapped).toBe(false);
  });

  it('cell distance counts diagonals as one (5e)', () => {
    const g = square();
    expect(cellDistance(g, { col: 0, row: 0 }, { col: 3, row: 1 })).toBe(3);
    expect(cellDistance(g, { col: 0, row: 0 }, { col: -2, row: -5 })).toBe(5);
  });

  it('names cells like the old cellName, now with offsets', () => {
    const g = square(140);
    for (const [x, y] of [[0, 0], [139, 139], [140 * 27 + 3, 140 * 6 + 1], [140 * 702, 5]]) expect(gridCellName(g, x, y)).toBe(cellName(x, y, 140));
    expect(gridCellName(square(100, 50, 0), 40, 10)).toBe('-');
    expect(gridCellName(square(100, 50, 0), 160, 10)).toBe('B1');
    expect(cellLabel(g, 10, 10)).toBe('square A1');
    expect(cellLabel({ ...g, kind: 'none' }, 10, 10)).toBe('');
  });

  it('segments cover only the visible rect and respect the cap', () => {
    const g = square(100);
    const seg = gridSegments(g, { minX: 150, minY: 0, maxX: 420, maxY: 250 })!;
    // verticals at 200, 300, 400; horizontals at 0, 100, 200
    expect(seg.length / 4).toBe(6);
    expect(seg.slice(0, 4)).toEqual([200, 0, 200, 250]);
    expect(gridSegments(g, { minX: 0, minY: 0, maxX: 1e6, maxY: 1e6 }, 1000)).toBeNull();
  });

  it('nudges one side', () => {
    expect(gridNudge(square(70), 5, 5, 1, 0)).toEqual({ x: 70, y: 0 });
    expect(gridNudge(square(70), 5, 5, 0, -1)).toEqual({ x: 0, y: -70 });
    expect(gridNudge({ ...square(), kind: 'none' }, 0, 0, 1, 0)).toBeNull();
  });
});

describe('hex grids', () => {
  for (const o of ['flat', 'pointed'] as const) {
    describe(o, () => {
      const g = hex(o, 100, 7, -3);
      const R = hexRadius(g);

      it('round-trips every cell centre and stays in the cell near its edge', () => {
        for (let row = -3; row <= 4; row++)
          for (let col = -3; col <= 4; col++) {
            const c = cellCentre(g, { col, row });
            expect(cellAt(g, c.x, c.y)).toEqual({ col, row });
            // 90% of the way to each corner is still inside.
            const k = cellCorners(g, { col, row });
            for (let i = 0; i < 12; i += 2) expect(cellAt(g, c.x + (k[i] - c.x) * 0.9, c.y + (k[i + 1] - c.y) * 0.9)).toEqual({ col, row });
          }
      });

      it('has flat-to-flat width pxPerSquare and the right orientation', () => {
        const k = cellCorners(g, { col: 0, row: 0 });
        const xs = k.filter((_, i) => i % 2 === 0);
        const ys = k.filter((_, i) => i % 2 === 1);
        const w = Math.max(...xs) - Math.min(...xs);
        const h = Math.max(...ys) - Math.min(...ys);
        if (o === 'pointed') {
          expect(w).toBeCloseTo(100, 6);
          expect(h).toBeCloseTo(2 * R, 6);
        } else {
          expect(h).toBeCloseTo(100, 6);
          expect(w).toBeCloseTo(2 * R, 6);
        }
        // Cell (0, 0) touches the offset corner.
        expect(Math.min(...xs)).toBeCloseTo(7, 6);
        expect(Math.min(...ys)).toBeCloseTo(-3, 6);
      });

      it('neighbours are one flat-to-flat width apart and one hex away', () => {
        const a = cellCentre(g, { col: 2, row: 2 });
        let n = 0;
        for (let dr = -1; dr <= 1; dr++)
          for (let dc = -1; dc <= 1; dc++) {
            const c = { col: 2 + dc, row: 2 + dr };
            const p = cellCentre(g, c);
            const d = Math.hypot(p.x - a.x, p.y - a.y);
            if (Math.abs(d - 100) < 1e-6) {
              n++;
              expect(cellDistance(g, { col: 2, row: 2 }, c)).toBe(1);
            }
          }
        expect(n).toBe(6);
        expect(cellDistance(g, { col: 0, row: 0 }, { col: 0, row: 0 })).toBe(0);
      });

      it('hex distance along a straight line of hexes', () => {
        // Walk 5 steps in one lattice direction: distance 5.
        const start = cellCentre(g, { col: 0, row: 0 });
        const dir = o === 'pointed' ? { x: 100, y: 0 } : { x: 0, y: 100 };
        const end = cellAt(g, start.x + dir.x * 5, start.y + dir.y * 5)!;
        expect(cellDistance(g, { col: 0, row: 0 }, end)).toBe(5);
      });

      it('nearest vertex is a corner and snapping picks the nearer of centre / corner', () => {
        const c = cellCentre(g, { col: 1, row: 1 });
        const k = cellCorners(g, { col: 1, row: 1 });
        const v = nearestVertex(g, c.x + (k[0] - c.x) * 0.8, c.y + (k[1] - c.y) * 0.8)!;
        close(v, { x: k[0], y: k[1] });
        close(snapToGrid(g, c.x + (k[0] - c.x) * 0.2, c.y + (k[1] - c.y) * 0.2, 'any'), c);
        close(snapToGrid(g, c.x + (k[0] - c.x) * 0.8, c.y + (k[1] - c.y) * 0.8, 'any'), { x: k[0], y: k[1] });
        close(snapToGrid(g, c.x + 3, c.y + 2, 'vertex'), nearestVertex(g, c.x + 3, c.y + 2)!);
      });

      it('nudge moves to a neighbouring centre; repeated nudges along the zig-zag axis stay in the column', () => {
        const c = cellCentre(g, { col: 3, row: 3 });
        const across = o === 'pointed' ? gridNudge(g, c.x, c.y, 1, 0)! : gridNudge(g, c.x, c.y, 0, 1)!;
        close(across, o === 'pointed' ? { x: 100, y: 0 } : { x: 0, y: 100 });
        // Two zig-zag steps return to the same x (pointed) / y (flat).
        let p = { ...c };
        for (let i = 0; i < 2; i++) {
          const d = o === 'pointed' ? gridNudge(g, p.x, p.y, 0, -1)! : gridNudge(g, p.x, p.y, -1, 0)!;
          expect(Math.hypot(d.x, d.y)).toBeCloseTo(100, 6);
          p = { x: p.x + d.x, y: p.y + d.y };
        }
        if (o === 'pointed') expect(p.x).toBeCloseTo(c.x, 6);
        else expect(p.y).toBeCloseTo(c.y, 6);
      });

      it('names cells by offset coordinates', () => {
        const c = cellCentre(g, { col: 2, row: 6 });
        expect(gridCellName(g, c.x, c.y)).toBe('C7');
        expect(cellLabel(g, c.x, c.y)).toBe('hex C7');
      });

      it('segments: each hex edge once, only near the rect, capped', () => {
        const seg = gridSegments(g, { minX: 200, minY: 200, maxX: 600, maxY: 500 })!;
        expect(seg.length % 4).toBe(0);
        const keys = new Set<string>();
        for (let i = 0; i < seg.length; i += 4) {
          const len = Math.hypot(seg[i + 2] - seg[i], seg[i + 3] - seg[i + 1]);
          expect(len).toBeCloseTo(R, 6);
          const a = `${seg[i].toFixed(3)},${seg[i + 1].toFixed(3)}`;
          const b = `${seg[i + 2].toFixed(3)},${seg[i + 3].toFixed(3)}`;
          const k = a < b ? a + b : b + a;
          expect(keys.has(k)).toBe(false);
          keys.add(k);
          // Every segment touches the (padded) rect.
          expect(Math.max(seg[i], seg[i + 2])).toBeGreaterThanOrEqual(200);
          expect(Math.min(seg[i], seg[i + 2])).toBeLessThanOrEqual(600);
        }
        // Roughly 3 edges per visible hex: (400 x 300) / hex area.
        const hexArea = (3 * Math.sqrt(3) * R * R) / 2;
        expect(keys.size).toBeGreaterThan(((400 * 300) / hexArea) * 2);
        expect(gridSegments(g, { minX: 0, minY: 0, maxX: 1e5, maxY: 1e5 }, 5000)).toBeNull();
      });

      it("the shader's distance-to-line agrees with the cell geometry", () => {
        const p = gridShaderParams(g);
        expect(p.kind).toBe(o === 'pointed' ? 2 : 3);
        const c = cellCentre(g, { col: 2, row: 1 });
        expect(distanceToGridLine(g, c.x, c.y)).toBeCloseTo(50, 6); // centre: one inradius
        const k = cellCorners(g, { col: 2, row: 1 });
        // Edge midpoints are on the line; points 10 px inside along the inward normal are 10 away.
        for (let i = 0; i < 6; i++) {
          const j = (i + 1) % 6;
          const mx = (k[2 * i] + k[2 * j]) / 2;
          const my = (k[2 * i + 1] + k[2 * j + 1]) / 2;
          expect(distanceToGridLine(g, mx, my)).toBeCloseTo(0, 6);
          const nx = (c.x - mx) / 50;
          const ny = (c.y - my) / 50;
          expect(distanceToGridLine(g, mx + nx * 10, my + ny * 10)).toBeCloseTo(10, 6);
        }
      });
    });
  }

  it('square distance-to-line', () => {
    const g = square(100, 10, 0);
    expect(distanceToGridLine(g, 10, 37)).toBeCloseTo(0, 9);
    expect(distanceToGridLine(g, 35, 50)).toBeCloseTo(25, 9);
    expect(distanceToGridLine(g, -40, 50)).toBeCloseTo(50, 9);
    expect(distanceToGridLine({ ...g, kind: 'none' }, 0, 0)).toBe(Infinity);
  });
});
