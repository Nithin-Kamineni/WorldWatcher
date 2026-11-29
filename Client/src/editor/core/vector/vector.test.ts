import { describe, expect, it } from 'vitest';
import { applyVectorDelta, compareRegionOrder, invertVectorDelta, normalizePaths, normalizeRegions, normalizeShapes, type PathItem, type RegionItem } from '../document/vector';
import { migrate } from '../document/migrate';
import { dashIntervals, fittedPeriod, isContinuous, stylePeriod } from './dash';
import { pathGeometry, regionGeometry, shapeGeometry } from './geometry';
import { deletePoint, insertPointAt, joinPaths, reversePath, splitPath } from './pathEdit';
import { areaInUnits, chaikin, formatArea, pointInPolygon, polygonArea, signedPolygonArea, smoothRounds } from './polygon';
import { cumulativeLengths, nearestOnPolyline, polylineLength, resampleEven, sampleSpline, simplifyPolyline } from './spline';
import { VectorIndex } from './VectorIndex';
import { applyWobble, wobbleNoise } from './wobble';

const path = (id: string, points: number[], extra: Partial<PathItem> = {}): PathItem => ({ id, layer: 'L', points, style: 'solid', colour: '#000000', width: 4, ...extra });
const region = (id: string, points: number[], extra: Partial<RegionItem> = {}): RegionItem => ({ id, layer: 'R', points, colour: '#ff0000', borderWidth: 2, borderStyle: 'solid', innerOpacity: 0.3, ...extra });

/** FNV-1a over values quantised to 1/64 px. */
function fnv(xs: readonly number[]): string {
  let h = 0x811c9dc5;
  for (const v of xs) {
    const q = Math.round(v * 64) | 0;
    for (let b = 0; b < 4; b++) {
      h ^= (q >>> (8 * b)) & 0xff;
      h = Math.imul(h, 0x01000193);
    }
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

describe('spline', () => {
  it('passes through every control point and keeps segment indices', () => {
    const pts = [0, 0, 100, 0, 100, 100, 0, 100];
    const s = sampleSpline(pts, false, 4);
    for (let k = 0; k < 4; k++) {
      const i = s.seg.indexOf(k);
      if (k < 3) expect([s.xy[2 * i], s.xy[2 * i + 1]]).toEqual([pts[2 * k], pts[2 * k + 1]]);
    }
    expect(s.xy.slice(-2)).toEqual([0, 100]);
    expect(Math.max(...s.seg)).toBe(2);
    // Closed: wraps, 4 segments, no repeated first point.
    const c = sampleSpline(pts, true, 4);
    expect(Math.max(...c.seg)).toBe(3);
  });

  it('a straight line samples straight, and its arc length is exact', () => {
    const s = sampleSpline([0, 0, 50, 0, 100, 0], false, 5);
    for (let i = 1; i < s.xy.length; i += 2) expect(Math.abs(s.xy[i])).toBeLessThan(1e-9);
    expect(polylineLength(s.xy)).toBeCloseTo(100, 9);
  });

  it('centripetal: no overshoot loop on uneven spacing', () => {
    const s = sampleSpline([0, 0, 1, 0, 100, 0, 100, 1], false, 1);
    const ys = s.xy.filter((_, i) => i % 2 === 1);
    expect(Math.max(...ys)).toBeLessThan(10);
  });

  it('resampleEven spaces points evenly; nearest point; simplify', () => {
    const r = resampleEven([0, 0, 100, 0], 10);
    expect(r.length / 2).toBe(11);
    const cum = cumulativeLengths(r);
    for (let i = 1; i < cum.length; i++) expect(cum[i] - cum[i - 1]).toBeCloseTo(10, 9);
    const hit = nearestOnPolyline([0, 0, 100, 0, 100, 100], 120, 50)!;
    expect(hit).toMatchObject({ i: 1, x: 100, y: 50, dist: 20 });
    expect(simplifyPolyline([0, 0, 50, 0.1, 100, 0, 100, 50], 1)).toEqual([0, 0, 100, 0, 100, 50]);
  });
});

describe('polygon', () => {
  const sq = [0, 0, 100, 0, 100, 100, 0, 100];
  it('area in px² and map units² (perPixel squared)', () => {
    expect(polygonArea(sq)).toBe(10000);
    expect(signedPolygonArea(sq)).toBeGreaterThan(0); // clockwise on screen
    expect(signedPolygonArea([...sq].reverse().flatMap((_, i, a) => (i % 2 === 0 ? [a[i + 1], a[i]] : [])))).toBeLessThan(0);
    expect(areaInUnits(10000, 0.5)).toBe(2500);
    expect(formatArea(10000, 0.5, 'mi')).toBe('2500 mi² · 10,000 px²');
    expect(formatArea(4e8, 0.5, 'mi')).toBe('100.0M mi² · 400.0M px²');
  });

  it('point in polygon, Chaikin smoothing stays inside and shrinks the area a little', () => {
    expect(pointInPolygon(sq, 50, 50)).toBe(true);
    expect(pointInPolygon(sq, 150, 50)).toBe(false);
    expect(smoothRounds(undefined)).toBe(0);
    expect(smoothRounds(1)).toBe(4);
    const sm = chaikin(sq, 2);
    expect(sm.length).toBe(sq.length * 4);
    for (let i = 0; i < sm.length; i += 2) expect(pointInPolygon(sq, sm[i] * 0.999 + 0.05, sm[i + 1] * 0.999 + 0.05)).toBe(true);
    expect(polygonArea(sm)).toBeLessThan(10000);
    expect(polygonArea(sm)).toBeGreaterThan(8000);
  });
});

describe('wobble (seeded, integer hash)', () => {
  it('is deterministic, tapers to zero at the ends, and bounded by the amplitude', () => {
    const line = resampleEven([0, 0, 1000, 0], 4);
    const a = applyWobble(line, 6, 30, 42);
    const b = applyWobble(line, 6, 30, 42);
    expect(a).toEqual(b);
    expect(applyWobble(line, 6, 30, 43)).not.toEqual(a);
    expect(a.slice(0, 2)).toEqual([0, 0]);
    expect(a.slice(-2)).toEqual([1000, 0]);
    for (let i = 1; i < a.length; i += 2) expect(Math.abs(a[i])).toBeLessThanOrEqual(6 + 1e-9);
    for (let s = 0; s < 500; s += 7) expect(Math.abs(wobbleNoise(7, s, 20))).toBeLessThanOrEqual(1);
  });

  it('golden hash: a rough road (a change to the wobble must fail here)', () => {
    const g = pathGeometry(path('g', [0, 0, 400, 120, 900, 60, 1300, 300], { roughness: 0.6, seed: 1234, width: 6 }));
    expect(g.line.length).toBeGreaterThan(400);
    expect(fnv(g.line)).toBe(GOLDEN_WOBBLE);
  });
});
const GOLDEN_WOBBLE = '2f72c64c';

describe('dash maths (WD strips)', () => {
  it('period scales with width; closed loops fit a whole number of repeats', () => {
    expect(stylePeriod('dashed', 4)).toBe(12);
    expect(stylePeriod('dotted', 4)).toBe(8);
    expect(fittedPeriod('dashed', 4, 100, true)).toBeCloseTo(100 / 8, 9);
    expect(fittedPeriod('dashed', 4, 100, false)).toBe(12);
    expect(isContinuous('solid')).toBe(true);
    expect(isContinuous('dashDot')).toBe(false);
  });

  it('dash intervals follow the strip: dashed = 30/48 on per period', () => {
    const iv = dashIntervals('dashed', 16, 96);
    expect(iv).toEqual([[1, 31], [49, 79]]);
    const dd = dashIntervals('dashDot', 16, 56);
    expect(dd).toEqual([[1, 31], [37, 51]]);
    expect(dashIntervals('solid', 4, 50)).toEqual([[0, 50]]);
    for (const [a, b] of dashIntervals('hash', 3, 500)) expect(b).toBeGreaterThan(a);
  });
});

describe('path edit', () => {
  const p = path('p', [0, 0, 100, 0, 200, 0, 300, 0]);
  it('insert where clicked, delete, reverse', () => {
    const ins = insertPointAt(p, 150, 3)!;
    expect(ins.index).toBe(2);
    expect(ins.path.points.slice(4, 6).map(Math.round)).toEqual([150, 0]);
    expect(deletePoint(p, 1)!.points).toEqual([0, 0, 200, 0, 300, 0]);
    expect(deletePoint(path('q', [0, 0, 1, 1]), 0)).toBeNull();
    expect(reversePath(p).points).toEqual([300, 0, 200, 0, 100, 0, 0, 0]);
  });

  it('split an open path in two (shared point), a closed one opens at the point', () => {
    const [a, b] = splitPath(p, 2, 'p2')!;
    expect(a).toMatchObject({ id: 'p', points: [0, 0, 100, 0, 200, 0] });
    expect(b).toMatchObject({ id: 'p2', points: [200, 0, 300, 0] });
    expect(splitPath(p, 0)).toBeNull();
    const loop = path('l', [0, 0, 100, 0, 100, 100], { closed: true });
    const [open] = splitPath(loop, 1)!;
    expect(open.closed).toBeUndefined();
    expect(open.points).toEqual([100, 0, 100, 100, 0, 0, 100, 0]);
  });

  it('join welds touching ends, bridges distant ones, and split+join round-trips', () => {
    const [a, b] = splitPath(p, 2, 'p2')!;
    expect(joinPaths(a, 'end', b, 'start')!.points).toEqual(p.points);
    expect(joinPaths(b, 'start', a, 'end')!.points).toEqual(reversePath(p).points);
    const far = path('f', [500, 0, 600, 0]);
    expect(joinPaths(p, 'end', far, 'start')!.points).toEqual([...p.points, 500, 0, 600, 0]);
    expect(joinPaths(p, 'end', p, 'start')).toBeNull();
  });
});

describe('document + delta + order', () => {
  it('normalise drops bad entries and keeps defaults omitted; migrate keeps the collections', () => {
    expect(normalizePaths([{ id: 'a', layer: 'L', points: [0, 0, 1, 1], style: 'nope', width: -1 }, { id: 'b', layer: 'L', points: [0, 0] }, null])).toEqual([
      { id: 'a', layer: 'L', points: [0, 0, 1, 1], style: 'solid', colour: '#3b2a1a', width: 3 },
    ]);
    expect(normalizeRegions([{ id: 'r', layer: 'R', points: [0, 0, 1, 0, 0, 1], sort: 0, smoothing: 0.5 }])[0]).toMatchObject({ smoothing: 0.5, borderStyle: 'solid' });
    expect(normalizeShapes([{ id: 's', layer: 'L', kind: 'ellipse', box: { cx: 0, cy: 0, rx: 5, ry: 3 }, fill: { material: 'grass' } }])[0]).toMatchObject({ kind: 'ellipse', fill: { material: 'grass', opacity: 1 } });
    expect(normalizeShapes([{ id: 's', layer: 'L', kind: 'rect', box: { cx: 0, cy: 0, rx: 0, ry: 3 } }])).toEqual([]);
    const doc = migrate({ schemaVersion: 1, mode: 'atlas', paths: [{ id: 'a', layer: 'L', points: [0, 0, 1, 1], style: 'dashed', colour: '#112233', width: 2 }], regions: 'junk' });
    expect(doc.paths[0].style).toBe('dashed');
    expect(doc.regions).toEqual([]);
  });

  it('delta apply/invert round-trips and keeps identity of untouched items', () => {
    const a = path('a', [0, 0, 1, 1]);
    const b = path('b', [0, 0, 2, 2]);
    const list = [a, b];
    const d = { put: [path('a', [5, 5, 6, 6]), path('c', [0, 0, 3, 3])], remove: ['b'] };
    const next = applyVectorDelta(list, d);
    expect(next.map((x) => x.id)).toEqual(['a', 'c']);
    const back = applyVectorDelta(next, invertVectorDelta(list, d));
    expect(back.map((x) => x.id).sort()).toEqual(['a', 'b']);
    expect(back.find((x) => x.id === 'b')).toBe(b);
  });

  it('territory sort order: sort, then id', () => {
    const rs = [region('b', [], { sort: 1 }), region('c', []), region('a', []), region('z', [], { sort: -2 })];
    expect([...rs].sort(compareRegionOrder).map((r) => r.id)).toEqual(['z', 'a', 'c', 'b']);
  });
});

describe('geometry cache + index', () => {
  it('geometry is cached per item identity', () => {
    const p = path('p', [0, 0, 100, 0]);
    expect(pathGeometry(p)).toBe(pathGeometry(p));
    expect(pathGeometry({ ...p })).not.toBe(pathGeometry(p));
    const r = region('r', [0, 0, 100, 0, 100, 100, 0, 100], { smoothing: 0.5 });
    expect(regionGeometry(r).area).toBeLessThan(10000);
    expect(shapeGeometry({ id: 's', layer: 'L', kind: 'rect', points: [], box: { cx: 50, cy: 50, rx: 50, ry: 25 }, fill: { material: null, colour: '#000000', opacity: 1 } }).area).toBeCloseTo(5000, 6);
  });

  it('VectorIndex follows deltas; hit test ranks paths over territories, higher sort first', () => {
    const listeners: Array<(c: 'paths' | 'regions' | 'shapes' | null, d: { put: never[]; remove: string[] } | null) => void> = [];
    const doc = { paths: [] as PathItem[], regions: [] as RegionItem[], shapes: [] };
    const idx = new VectorIndex();
    idx.attach({ doc, onVector: (l) => (listeners.push(l as never), () => undefined) });
    idx.apply('regions', { put: [region('low', [0, 0, 200, 0, 200, 200, 0, 200]), region('high', [50, 50, 150, 50, 150, 150, 50, 150], { sort: 2 })], remove: [] });
    idx.apply('paths', { put: [path('road', [0, 100, 200, 100], { width: 6 })], remove: [] });
    expect(idx.hitTest(100, 101, 1).map((h) => h.item.id)).toEqual(['road', 'high', 'low']);
    expect(idx.hitTest(10, 10, 1).map((h) => h.item.id)).toEqual(['low']);
    expect(idx.hitTest(100, 110, 1, { coll: 'paths' })).toEqual([]);
    idx.apply('paths', { put: [], remove: ['road'] });
    expect(idx.size).toBe(2);
    expect(idx.search({ minX: 160, minY: 0, maxX: 170, maxY: 10 }).map((e) => e.item.id)).toEqual(['low']);
  });
});
