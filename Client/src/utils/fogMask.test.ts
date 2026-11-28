import { describe, expect, it } from 'vitest';
import { createFogState, type FogState } from '../types/fog';
import {
  cloneFogGrid,
  decodeFogGrid,
  encodeFogGrid,
  fogGridsEqual,
  markCircle,
  markPolygon,
  setAllCells,
  type FogGrid,
} from './fogMask';

function grid(cols: number, rows: number, lit: number[] = []): FogGrid {
  const cells = new Uint8Array(cols * rows);
  for (const i of lit) cells[i] = 1;
  return { cols, rows, cells };
}

function fog(cols: number, rows: number, explored: string): FogState {
  return { enabled: true, cols, rows, explored };
}

const litCount = (g: FogGrid) => g.cells.reduce((n, c) => n + c, 0);

describe('encodeFogGrid / decodeFogGrid', () => {
  it('round-trips a pattern whose cell count is not a multiple of 8', () => {
    const g = grid(7, 5, [0, 1, 8, 13, 20, 33, 34]);
    const decoded = decodeFogGrid(fog(7, 5, encodeFogGrid(g)));
    expect(decoded).not.toBeNull();
    expect(fogGridsEqual(decoded!, g)).toBe(true);
  });

  it('round-trips a full-size random mask (the ~120-cell long edge real floors use)', () => {
    const state = createFogState(2500, 1800);
    expect(state.cols).toBe(120);
    const g = grid(state.cols, state.rows);
    for (let i = 0; i < g.cells.length; i += 1) g.cells[i] = (i * 2654435761) % 7 < 3 ? 1 : 0;
    const decoded = decodeFogGrid({ ...state, explored: encodeFogGrid(g) });
    expect(fogGridsEqual(decoded!, g)).toBe(true);
  });

  it('packs 8 cells per byte, least-significant bit first', () => {
    // cells 0 and 9 lit in a 16-cell grid -> bytes [0b00000001, 0b00000010]
    expect(encodeFogGrid(grid(4, 4, [0, 9]))).toBe(btoa(String.fromCharCode(1, 2)));
  });

  it('round-trips all-hidden and all-explored', () => {
    const blank = grid(10, 3);
    const full = setAllCells(blank, 1);
    expect(fogGridsEqual(decodeFogGrid(fog(10, 3, encodeFogGrid(blank)))!, blank)).toBe(true);
    expect(fogGridsEqual(decodeFogGrid(fog(10, 3, encodeFogGrid(full)))!, full)).toBe(true);
  });
});

describe('decodeFogGrid degrades to "nothing explored"', () => {
  it('an empty explored string (fog on, nothing seen yet) is an all-hidden grid of the stored size', () => {
    const g = decodeFogGrid(fog(12, 8, ''));
    expect(g).toMatchObject({ cols: 12, rows: 8 });
    expect(g!.cells).toHaveLength(96);
    expect(litCount(g!)).toBe(0);
  });

  it('malformed base64 is all-hidden, not an exception', () => {
    const g = decodeFogGrid(fog(12, 8, '!!!not base64***'));
    expect(g).not.toBeNull();
    expect(litCount(g!)).toBe(0);
  });

  it('a mask sized for a different resolution (background image swapped) is all-hidden', () => {
    const oldMask = encodeFogGrid(setAllCells(grid(120, 80), 1));
    const g = decodeFogGrid(fog(120, 90, oldMask));
    expect(g).toMatchObject({ cols: 120, rows: 90 });
    expect(litCount(g!)).toBe(0);
  });

  it('no fog record, or one with no usable resolution, yields null (no grid at all)', () => {
    expect(decodeFogGrid(null)).toBeNull();
    expect(decodeFogGrid(undefined)).toBeNull();
    expect(decodeFogGrid(fog(0, 0, ''))).toBeNull();
    expect(decodeFogGrid(fog(-3, 10, 'AAAA'))).toBeNull();
    expect(decodeFogGrid({ enabled: true } as FogState)).toBeNull();
  });
});

describe('painting the mask', () => {
  it('markCircle lights cells whose centre is inside the circle and reports a change', () => {
    // 10x10 grid over a 100x100 image: 10px cells. Circle at the centre, r=15.
    const g = grid(10, 10);
    expect(markCircle(g, 100, 100, 50, 50, 15, 1)).toBe(true);
    // centres (45,45),(55,45),(45,55),(55,55) are ~7px away; (35,45) is ~15.8px -> out.
    expect(g.cells[4 * 10 + 4]).toBe(1);
    expect(g.cells[5 * 10 + 5]).toBe(1);
    expect(g.cells[0]).toBe(0);
    // painting the same thing again changes nothing
    expect(markCircle(g, 100, 100, 50, 50, 15, 1)).toBe(false);
  });

  it('markCircle clamps to the grid at the image edge', () => {
    const g = grid(10, 10);
    markCircle(g, 100, 100, 0, 0, 1000, 1);
    expect(litCount(g)).toBe(100);
  });

  it('markPolygon scanline-fills a rectangle and only it', () => {
    const g = grid(10, 10);
    // image-space rect x 20..60, y 30..50 -> cols 2..5, rows 3..4 (cell centres inside)
    expect(markPolygon(g, 100, 100, [20, 30, 60, 30, 60, 50, 20, 50], 1)).toBe(true);
    const lit: number[] = [];
    g.cells.forEach((c, i) => c && lit.push(i));
    expect(lit).toEqual([32, 33, 34, 35, 42, 43, 44, 45]);
  });

  it('markPolygon ignores a degenerate polygon', () => {
    const g = grid(10, 10);
    expect(markPolygon(g, 100, 100, [0, 0, 50, 50], 1)).toBe(false);
    expect(litCount(g)).toBe(0);
  });

  it('cloneFogGrid is independent of the original', () => {
    const a = grid(4, 4, [1]);
    const b = cloneFogGrid(a);
    b.cells[2] = 1;
    expect(a.cells[2]).toBe(0);
    expect(fogGridsEqual(a, b)).toBe(false);
  });
});
