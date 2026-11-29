import { describe, expect, it } from 'vitest';
import { coastContours, coastPath, expandCoastEdges, simplifyPolyline, snapToCoast, traceContours, type CoastField } from './coastSnap';
import { polygonArea } from './polygon';

/** A disc of land (radius r world px) centred at (cx, cy): signed distance, + = sea. */
function discField(w: number, h: number, s: number, cx: number, cy: number, r: number): CoastField {
  const data = new Float32Array(w * h);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) data[j * w + i] = Math.hypot((i + 0.5) * s - cx, (j + 0.5) * s - cy) - r;
  return { data, width: w, height: h, worldPerTexel: s };
}

describe('coast snap: marching squares', () => {
  it('traces one closed loop round a disc, every point on the circle', () => {
    const f = discField(64, 64, 4, 128, 128, 80);
    const cs = traceContours(f);
    expect(cs).toHaveLength(1);
    const c = cs[0];
    expect(c.closed).toBe(true);
    for (let q = 0; q < c.xy.length; q += 2) expect(Math.abs(Math.hypot(c.xy[q] - 128, c.xy[q + 1] - 128) - 80)).toBeLessThan(0.5);
    expect(c.length).toBeCloseTo(2 * Math.PI * 80, -1);
    expect(polygonArea(Array.from(c.xy))).toBeGreaterThan(Math.PI * 80 * 80 * 0.98);
  });

  it('two islands = two loops; land cut by the grid edge = an open contour', () => {
    const a = discField(80, 40, 4, 64, 80, 40);
    const b = discField(80, 40, 4, 250, 80, 30);
    const both = { ...a, data: a.data.map((v, i) => Math.min(v, b.data[i])) };
    const cs = traceContours(both);
    expect(cs.filter((c) => c.closed)).toHaveLength(2);
    const edge = traceContours(discField(40, 40, 4, 0, 80, 50));
    expect(edge).toHaveLength(1);
    expect(edge[0].closed).toBe(false);
  });

  it('handles saddles without crossing chains', () => {
    // Diagonal land texels: a checker 2x2 in a sea.
    const w = 6, h = 6;
    const data = new Float32Array(w * h).fill(10);
    data[2 * w + 2] = -10;
    data[3 * w + 3] = -10;
    const cs = traceContours({ data, width: w, height: h, worldPerTexel: 1 });
    for (const c of cs) expect(c.closed).toBe(true);
    const pts = cs.reduce((n, c) => n + c.xy.length / 2, 0);
    expect(pts).toBe(8);
  });
});

describe('coast snap: snapping and the coast path', () => {
  const f = discField(64, 64, 4, 128, 128, 80);
  const cc = coastContours(f);

  it('snaps to the nearest coast point within the radius, else null', () => {
    const s = snapToCoast(cc, 128 + 90, 128, 20)!;
    expect(s).not.toBeNull();
    expect(Math.hypot(s.x - 128, s.y - 128)).toBeCloseTo(80, 0);
    expect(s.y).toBeCloseTo(128, 0);
    expect(s.dist).toBeCloseTo(10, 0);
    expect(snapToCoast(cc, 128, 128, 20)).toBeNull();
  });

  it('the coast path between two snaps follows the shorter arc, on the circle', () => {
    const a = snapToCoast(cc, 128 + 85, 128, 20)!; // east
    const b = snapToCoast(cc, 128, 128 + 85, 20)!; // south
    const path = coastPath(cc, a, b);
    expect(path.length / 2).toBeGreaterThan(10);
    for (let q = 0; q < path.length; q += 2) {
      expect(Math.abs(Math.hypot(path[q] - 128, path[q + 1] - 128) - 80)).toBeLessThan(0.5);
      // Quarter arc from east to south (y down): x >= centre, y >= centre.
      expect(path[q]).toBeGreaterThan(127);
      expect(path[q + 1]).toBeGreaterThan(127);
    }
    // Ordered from a to b: x decreases overall.
    expect(path[0]).toBeGreaterThan(path[path.length - 2]);
    // The other way round is also the short way when reversed.
    const back = coastPath(cc, b, a);
    expect(back.length).toBe(path.length);
    expect(back[0]).toBeCloseTo(path[path.length - 2]);
  });

  it('different contours -> straight edge (no path)', () => {
    const two = discField(80, 40, 4, 64, 80, 40);
    const other = discField(80, 40, 4, 250, 80, 30);
    const cc2 = coastContours({ ...two, data: two.data.map((v, i) => Math.min(v, other.data[i])) });
    const a = snapToCoast(cc2, 64 + 45, 80, 20)!;
    const b = snapToCoast(cc2, 250 - 35, 80, 20)!;
    expect(a.contour).not.toBe(b.contour);
    expect(coastPath(cc2, a, b)).toEqual([]);
  });

  it('expandCoastEdges inserts the coast only between consecutive snapped points', () => {
    const a = snapToCoast(cc, 128 + 85, 128, 20)!;
    const b = snapToCoast(cc, 128, 128 + 85, 20)!;
    // a (snapped), b (snapped), an inland point: the a->b edge follows the coast, b->inland and
    // inland->a stay straight.
    const pts = [a.x, a.y, b.x, b.y, 128, 128];
    const out = expandCoastEdges(cc, pts, [a, b, null]);
    expect(out.length).toBeGreaterThan(pts.length);
    expect(out.slice(0, 2)).toEqual([a.x, a.y]);
    expect(out.slice(-4)).toEqual([b.x, b.y, 128, 128]);
    // The territory now covers the quarter disc, not the triangle.
    const quarter = (Math.PI * 80 * 80) / 4;
    expect(polygonArea(out)).toBeGreaterThan(quarter * 0.97);
    expect(polygonArea(pts)).toBeLessThan(quarter * 0.7);
    // No coast: unchanged.
    expect(expandCoastEdges(null, pts, [a, b, null])).toEqual(pts);
  });

  it('simplifyPolyline keeps ends and drops collinear points', () => {
    expect(simplifyPolyline([0, 0, 1, 0, 2, 0, 3, 0], 0.1)).toEqual([0, 0, 3, 0]);
    expect(simplifyPolyline([0, 0, 1, 5, 2, 0], 0.1)).toEqual([0, 0, 1, 5, 2, 0]);
  });

  it('traces an 8K-sized field quickly enough to run on demand', () => {
    const big = discField(2048, 2048, 4, 4096, 4096, 3000);
    const t0 = performance.now();
    const cc8 = coastContours(big);
    const ms = performance.now() - t0;
    const t1 = performance.now();
    for (let i = 0; i < 1000; i++) snapToCoast(cc8, 4096 + 3000 + (i % 20), 4096, 64);
    const snapUs = ((performance.now() - t1) / 1000) * 1000;
    console.log(`marching squares 2048x2048: ${ms.toFixed(1)} ms, ${cc8.contours[0].xy.length / 2} pts; snap ${snapUs.toFixed(1)} us`);
    expect(cc8.contours).toHaveLength(1);
    expect(ms).toBeLessThan(1500);
  });
});
