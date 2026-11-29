import { describe, expect, it } from 'vitest';
import { combineSelection, mirrorPaths, normalizeLasso, pathsArea, pathsBounds, rasterizePaths, type Pt } from './polygon';

const rect = (x: number, y: number, w: number, h: number): Pt[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

const circle = (cx: number, cy: number, r: number, n = 128): Pt[] => Array.from({ length: n }, (_, i) => ({ x: cx + Math.cos((i / n) * Math.PI * 2) * r, y: cy + Math.sin((i / n) * Math.PI * 2) * r }));

const sum = (a: Uint8Array) => a.reduce((s, v) => s + v, 0);

describe('lasso polygon ops', () => {
  it('normalises a simple lasso and keeps its area', () => {
    const p = normalizeLasso(rect(10, 20, 100, 50));
    expect(p).toHaveLength(1);
    expect(pathsArea(p)).toBeCloseTo(5000, 0);
  });

  it('drops degenerate input: too few points, zero area, NaNs, repeats', () => {
    expect(normalizeLasso([])).toEqual([]);
    expect(normalizeLasso([{ x: 1, y: 1 }, { x: 5, y: 5 }])).toEqual([]);
    expect(normalizeLasso([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 20 }])).toEqual([]); // collinear
    expect(normalizeLasso([{ x: 3, y: 3 }, { x: 3, y: 3 }, { x: 3, y: 3 }, { x: 3, y: 3 }])).toEqual([]);
    const withNan = [...rect(0, 0, 10, 10), { x: NaN, y: 4 }, { x: Infinity, y: 1 }];
    expect(pathsArea(normalizeLasso(withNan))).toBeCloseTo(100, 0);
  });

  it('a self-intersecting freehand figure-8 selects both lobes', () => {
    // Bow tie: (0,0) -> (100,100) -> (100,0) -> (0,100): two triangles of 2500 each.
    const bow = normalizeLasso([{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 100 }]);
    expect(bow.length).toBe(2);
    expect(pathsArea(bow)).toBeCloseTo(5000, 0);
  });

  it('Shift adds (union) and Alt subtracts (difference), holes included', () => {
    const a = normalizeLasso(rect(0, 0, 100, 100));
    const b = normalizeLasso(rect(50, 0, 100, 100));
    expect(pathsArea(combineSelection(a, b, 'add'))).toBeCloseTo(15000, 0);
    expect(pathsArea(combineSelection(a, b, 'subtract'))).toBeCloseTo(5000, 0);
    expect(combineSelection(a, b, 'replace')).toBe(b);
    // Subtracting from the middle leaves a ring (outer + hole).
    const ring = combineSelection(a, normalizeLasso(rect(25, 25, 50, 50)), 'subtract');
    expect(ring.length).toBe(2);
    expect(pathsArea(ring)).toBeCloseTo(7500, 0);
    // Subtract everything -> empty; add to empty -> the lasso; subtract from empty -> empty.
    expect(combineSelection(a, normalizeLasso(rect(-10, -10, 200, 200)), 'subtract')).toEqual([]);
    expect(combineSelection([], b, 'add')).toBe(b);
    expect(combineSelection([], b, 'subtract')).toEqual([]);
  });

  it('mirror keeps the area and the bounds about the axis', () => {
    const p = normalizeLasso([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 50 }]);
    const m = mirrorPaths(p, 'h', 50);
    expect(pathsArea(m)).toBeCloseTo(pathsArea(p), 6);
    expect(pathsBounds(m)).toEqual(pathsBounds(p));
    // Mirrored paths still combine correctly (winding was kept consistent).
    expect(pathsArea(combineSelection(p, m, 'add'))).toBeGreaterThan(pathsArea(p));
  });
});

describe('polygon rasterisation', () => {
  it('covers an axis-aligned rect exactly, with fractional edges', () => {
    // World rect 10.5..30.5 x 4..10 at scale 0.5 -> mask 5.25..15.25 x 2..5.
    const cov = rasterizePaths([rect(10.5, 4, 20, 6)], 0.5, { x: 0, y: 0, w: 20, h: 8 });
    const at = (x: number, y: number) => cov[y * 20 + x];
    expect(at(10, 3)).toBe(255);
    expect(at(5, 3)).toBe(Math.round(0.75 * 255));
    expect(at(15, 3)).toBe(Math.round(0.25 * 255));
    expect(at(4, 3)).toBe(0);
    expect(at(10, 1)).toBe(0);
    expect(at(10, 5)).toBe(0);
    // Total coverage = area in mask px (10 x 3 = 30) * 255.
    expect(sum(cov) / 255).toBeCloseTo(30, 0);
  });

  it('a circle covers its area and its edge is anti-aliased, not stair-stepped', () => {
    const r = 200;
    const cov = rasterizePaths([circle(256, 256, r, 256)], 0.5, { x: 0, y: 0, w: 256, h: 256 });
    const maskArea = Math.PI * (r * 0.5) ** 2;
    expect(sum(cov) / 255 / maskArea).toBeGreaterThan(0.995);
    expect(sum(cov) / 255 / maskArea).toBeLessThan(1.005);
    let partial = 0;
    const levels = new Set<number>();
    for (const v of cov)
      if (v > 0 && v < 255) {
        partial++;
        levels.add(v);
      }
    // The rim is one-ish pixel of greys all the way round, with many distinct levels.
    expect(partial).toBeGreaterThan(2 * Math.PI * r * 0.5 * 0.8);
    expect(levels.size).toBeGreaterThan(30);
  });

  it('honours holes (non-zero) and clips to the rect', () => {
    const ring = combineSelection(normalizeLasso(rect(0, 0, 40, 40)), normalizeLasso(rect(10, 10, 20, 20)), 'subtract');
    const cov = rasterizePaths(ring, 1, { x: 0, y: 0, w: 40, h: 40 });
    expect(cov[20 * 40 + 20]).toBe(0);
    expect(cov[5 * 40 + 5]).toBe(255);
    expect(sum(cov) / 255).toBeCloseTo(1600 - 400, 0);
    // Rect offset: only the overlap is drawn.
    const part = rasterizePaths([rect(0, 0, 40, 40)], 1, { x: 30, y: 30, w: 20, h: 20 });
    expect(sum(part) / 255).toBeCloseTo(100, 0);
  });

  it('empty / degenerate paths raster to nothing', () => {
    expect(sum(rasterizePaths([], 0.5, { x: 0, y: 0, w: 8, h: 8 }))).toBe(0);
    expect(sum(rasterizePaths([[{ x: 0, y: 0 }, { x: 10, y: 0 }]], 0.5, { x: 0, y: 0, w: 8, h: 8 }))).toBe(0);
  });
});
