// The same cases as Server/tests/test_editor_output.py (services/print_tiles.py `plan`): the
// dialog's page count must match the PDF the backend builds.
import { describe, expect, it } from 'vitest';
import { battlemapPxPerInch, columnLabel, pageLabel, planPrint, type PrintOptions } from './printTiles';

const base: PrintOptions = { paper: 'a4', overlapMm: 10, marginMm: 6, mode: 'scale', pagesX: 2, pagesY: 2, orientation: 'auto' };

describe('print tiles', () => {
  it('labels columns like a spreadsheet', () => {
    expect([0, 1, 25, 26, 27, 51, 52].map(columnLabel)).toEqual(['A', 'B', 'Z', 'AA', 'AB', 'AZ', 'BA']);
    expect(pageLabel(1, 2)).toBe('B3');
  });

  it('prints a battlemap at 1 inch per square, picking the orientation with fewer pages', () => {
    const p = planPrint(30 * 140, 20 * 140, { ...base, pxPerInch: battlemapPxPerInch(140) });
    expect([p.orientation, p.cols, p.rows, p.pages]).toEqual(['portrait', 4, 2, 8]);
    expect(p.tiles[0].label).toBe('A1');
    expect(p.tiles[p.tiles.length - 1].label).toBe('D2');
    const ppm = 140 / 25.4;
    expect(p.tiles[1].x).toBeCloseTo((198 - 10) * ppm, 2);
    expect(p.tiles[3].x + p.tiles[3].w).toBeCloseTo(30 * 140, 2);
    // A 5 ft square is one inch on paper.
    expect(p.printMm[0]).toBeCloseTo(30 * 25.4, 0);
  });

  it('fits an atlas to N x M pages, the bigger print winning', () => {
    const p = planPrint(8192, 4096, { ...base, mode: 'fit' });
    expect(p.cols).toBeLessThanOrEqual(2);
    expect(p.rows).toBeLessThanOrEqual(2);
    expect(p.orientation).toBe('landscape');
    expect(8192 / p.pxPerMm).toBeCloseTo(2 * 285 - 10, 2);
  });

  it('handles zero overlap, one page, and refuses absurd plans', () => {
    const p = planPrint(100, 100, { ...base, paper: 'letter', overlapMm: 0, mode: 'fit', pagesX: 1, pagesY: 1 });
    expect(p.pages).toBe(1);
    expect(p.tiles[0].w).toBe(100);
    expect(() => planPrint(10000, 10000, { ...base, pxPerInch: 10 })).toThrow(/pages/);
    expect(() => planPrint(100, 100, { ...base, pxPerInch: undefined })).toThrow();
  });

  it('honours a forced orientation and clamps the overlap to 0..20 mm', () => {
    const p = planPrint(4200, 2800, { ...base, pxPerInch: 140, orientation: 'landscape', overlapMm: 99 });
    expect(p.orientation).toBe('landscape');
    const ppm = 140 / 25.4;
    expect(p.tiles[1].x).toBeCloseTo((285 - 20) * ppm, 2);
  });
});
