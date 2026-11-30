import { describe, expect, it } from 'vitest';
import { coastContours, coastPath, coastRun, expandCoastEdges, indexContours, simplifyPolyline, snapToCoast, traceContours, type CoastField } from './coastSnap';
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

/** Plan/10 GLB-S3: on a globe map the field wraps left-right, so the coast does too. */
describe('coast snap on a wrapped (globe) field', () => {
  const w = 64;
  const h = 64;
  const S = 4;
  const W = w * S; // 256 world px
  /** A disc of land of radius r centred at (cx, cy), drawn periodically in x with period W. */
  const wrappedDisc = (cx: number, cy: number, r: number): CoastField => {
    const data = new Float32Array(w * h);
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        const x = (i + 0.5) * S;
        const y = (j + 0.5) * S;
        let d = Infinity;
        for (const k of [-1, 0, 1]) d = Math.min(d, Math.hypot(x - cx - k * W, y - cy));
        data[j * w + i] = d - r;
      }
    return { data, width: w, height: h, worldPerTexel: S, wrapX: w };
  };
  // An island straddling the seam: half at the left edge, half at the right.
  const f = wrappedDisc(0, 128, 40);
  const maxStep = (xy: ArrayLike<number>, closed: boolean) => {
    let m = 0;
    const n = xy.length >> 1;
    for (let q = 0; q < (closed ? n : n - 1); q++) {
      const r = (q + 1) % n;
      m = Math.max(m, Math.hypot(xy[2 * r] - xy[2 * q], xy[2 * r + 1] - xy[2 * q + 1]));
    }
    return m;
  };

  it('traces ONE closed loop across the seam, unwrapped (consecutive points are neighbours)', () => {
    const flat = traceContours({ ...f, wrapX: 0 });
    expect(flat).toHaveLength(2);
    expect(flat.every((c) => !c.closed)).toBe(true);
    const cs = traceContours(f);
    expect(cs).toHaveLength(1);
    const c = cs[0];
    expect(c.closed).toBe(true);
    expect(c.shift ?? 0).toBe(0);
    expect(c.length).toBeCloseTo(2 * Math.PI * 40, -1);
    expect(maxStep(c.xy, true)).toBeLessThan(2 * S);
    // Every point lies on the circle round x = 0 or x = W (whichever copy it was unwrapped to).
    for (let q = 0; q < c.xy.length; q += 2) {
      const d = Math.min(Math.hypot(c.xy[q] - 0, c.xy[q + 1] - 128), Math.hypot(c.xy[q] - W, c.xy[q + 1] - 128));
      expect(Math.abs(d - 40)).toBeLessThan(0.5);
    }
    // And the copy is a real loop: its area is the whole disc.
    expect(Math.abs(polygonArea(Array.from(c.xy)))).toBeGreaterThan(Math.PI * 40 * 40 * 0.98);
  });

  it('snaps across the seam and reports the snap beside the query point', () => {
    const cc = coastContours(f);
    for (const qx of [W - 10, 10, W + 10, -10]) {
      const s = snapToCoast(cc, qx, 128 - 50, 20)!;
      expect(s, `query x ${qx}`).not.toBeNull();
      expect(Math.abs(s.x - qx)).toBeLessThan(20);
      expect(s.dist).toBeLessThan(20);
      // On the circle round the nearest copy of the centre.
      const cx = Math.round(qx / W) * W;
      expect(Math.abs(Math.hypot(s.x - cx, s.y - 128) - 40)).toBeLessThan(0.5);
    }
    // Far from any coast copy: nothing.
    expect(snapToCoast(cc, W / 2, 128, 20)).toBeNull();
  });

  it('the coast path between snaps on either side of the seam goes the short way, across it', () => {
    const cc = coastContours(f);
    const a = snapToCoast(cc, W - 30, 100, 20)!; // right edge, upper half
    const b = snapToCoast(cc, 30, 100, 20)!; // left edge, upper half
    const { pts, endShift } = coastRun(cc, a, b);
    expect(pts.length).toBeGreaterThan(4);
    // Continuous from a, over the top of the island (y < 128), arriving next to b one period on.
    expect(endShift).toBe(W);
    const line = [a.x, a.y, ...pts, b.x + endShift, b.y];
    expect(maxStep(line, false)).toBeLessThan(2 * S);
    for (let q = 1; q < line.length; q += 2) expect(line[q]).toBeLessThan(128);
    // The short way: about a quarter of the circle, not three quarters.
    let len = 0;
    for (let q = 2; q < line.length; q += 2) len += Math.hypot(line[q] - line[q - 2], line[q + 1] - line[q - 1]);
    expect(len).toBeLessThan(Math.PI * 40);
    // coastPath is the same points.
    expect(coastPath(cc, a, b)).toEqual(pts);
  });

  it('expandCoastEdges moves the points after a seam crossing one period over, so the outline stays whole', () => {
    const cc = coastContours(f);
    const a = snapToCoast(cc, W - 30, 100, 20)!;
    const b = snapToCoast(cc, 30, 100, 20)!;
    // a and b on the coast, then two points inland of b (left edge) back towards a. Closed.
    const pts = [a.x, a.y, b.x, b.y, 20, 150, -20 + W, 150];
    const out = expandCoastEdges(cc, pts, [a, b, null, null]);
    expect(out.slice(0, 2)).toEqual([a.x, a.y]);
    // b and the inland point after it are now one period over (x > W); the last point was given
    // on the right already and moves too, which keeps the closing edge short.
    expect(out.slice(-6)).toEqual([b.x + W, b.y, 20 + W, 150, W - 20 + W, 150]);
    // Simplified to 0.75 px, so steps are longer than a texel - but nothing jumps across the map.
    expect(maxStep(out.slice(0, -4), false)).toBeLessThan(24);
  });

  it('the closing run back over the seam closes the outline', () => {
    const cc = coastContours(f);
    const a = snapToCoast(cc, W - 30, 100, 20)!;
    const b = snapToCoast(cc, 30, 100, 20)!;
    const c = snapToCoast(cc, 5, 175, 20)!; // the bottom of the island
    // a -> b crosses the seam (b and c move by W), b -> c follows the left side of the island, and
    // the closing run c -> a arrives back at a: inserted, and every step in the outline - the
    // closing one included - is short (simplified to 0.75 px).
    const out = expandCoastEdges(cc, [a.x, a.y, b.x, b.y, c.x, c.y], [a, b, c]);
    const n = out.length;
    expect(maxStep(out, true)).toBeLessThan(24);
    expect(Math.abs(polygonArea(out))).toBeGreaterThan(Math.PI * 40 * 40 * 0.3);
    expect(out[n - 2]).toBeGreaterThan(W - 40); // c, one period over
  });

  it('a coast once round the globe (an ocean ringing it) is a loop with a one-period shift', () => {
    // Land below y = 128 + a wave, everywhere: the coast crosses the seam once and comes back to
    // its start one period over.
    const data = new Float32Array(w * h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) data[j * w + i] = 128 + 10 * Math.sin(((i + 0.5) * S * 2 * Math.PI) / W) - (j + 0.5) * S;
    const cs = traceContours({ data, width: w, height: h, worldPerTexel: S, wrapX: w });
    expect(cs).toHaveLength(1);
    expect(cs[0].closed).toBe(true);
    expect(Math.abs(cs[0].shift ?? 0)).toBe(W);
    expect(cs[0].length).toBeGreaterThan(W);
    const cc = indexContours(cs, 64, W);
    // Snaps on both sides of the seam; the path between them is short and continuous.
    const a = snapToCoast(cc, W - 8, 128, 20)!;
    const b = snapToCoast(cc, 8, 128, 20)!;
    const { pts, endShift } = coastRun(cc, a, b);
    const line = [a.x, a.y, ...pts, b.x + endShift, b.y];
    expect(maxStep(line, false)).toBeLessThan(2 * S);
    expect(Math.abs(b.x + endShift - a.x)).toBeLessThan(24);
  });

  it('flat fields are unchanged (no wrap fields on the result)', () => {
    const flat = coastContours(discField(64, 64, 4, 128, 128, 80));
    expect(flat.wrapW).toBeUndefined();
    const s = snapToCoast(flat, 128 + 90, 128, 20)!;
    expect(s.dx).toBeUndefined();
  });
});
