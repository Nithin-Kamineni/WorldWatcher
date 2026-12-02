import { describe, expect, it } from 'vitest';
import { simplifyPath, traceDownhill, wrapPoints, type DownhillInput } from './downhill';

/** A grid helper: height and sea from functions of (x, y). */
function grid(w: number, h: number, height: (x: number, y: number) => number, sea: (x: number, y: number) => boolean, joins?: ((x: number, y: number) => boolean) | null, rim = true) {
  const H = new Float32Array(w * h);
  const S = new Uint8Array(w * h);
  const J = joins ? new Uint8Array(w * h) : null;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      // A high rim, so the flat-map edge outlet only wins where a test means it to.
      H[y * w + x] = rim && (x === 0 || y === 0 || x === w - 1 || y === h - 1) ? 1000 : height(x, y);
      S[y * w + x] = sea(x, y) ? 1 : 0;
      if (J) J[y * w + x] = joins!(x, y) ? 1 : 0;
    }
  return { w, h, height: H, sea: S, joins: J };
}

const ok = (r: ReturnType<typeof traceDownhill>) => {
  if (r.status !== 'ok') throw new Error(`expected a course, got ${r.status}`);
  return r;
};

describe('traceDownhill', () => {
  it('runs down a valley to the sea, along the valley floor', () => {
    // Sea along the bottom rows; a V-shaped valley at x = 20 that falls toward the sea; the
    // ground right next to the source drops toward the near edge, but the valley wins.
    const g = grid(41, 40, (x, y) => Math.abs(x - 20) * 4 + (40 - y), (_x, y) => y >= 36);
    const r = ok(traceDownhill({ ...g, sx: 26, sy: 2 }));
    expect(r.outlet).toBe('sea');
    expect(r.path[0]).toEqual({ x: 26, y: 2 });
    expect(r.path.at(-1)!.y).toBe(36);
    // Once in the valley it stays on its floor.
    const tail = r.path.filter((p) => p.y > 15 && p.y < 36);
    expect(tail.length).toBeGreaterThan(10);
    for (const p of tail) expect(p.x).toBe(20);
  });

  it('spills out of a pit over its lowest rim', () => {
    // A bowl centred at (10, 10), rim height 10 everywhere except a notch (height 6) to the
    // east; beyond the notch the ground falls to the sea on the right.
    const g = grid(
      30,
      21,
      (x, y) => {
        const d = Math.max(Math.abs(x - 10), Math.abs(y - 10));
        if (d < 4) return 2; // the pit floor
        if (d === 4) return x === 14 && y === 10 ? 6 : 10; // rim with one notch
        return x > 14 ? 20 - x : 12; // outside: high, but falling east past the notch
      },
      (x) => x >= 28,
    );
    const r = ok(traceDownhill({ ...g, sx: 10, sy: 10 }));
    expect(r.outlet).toBe('sea');
    expect(r.path.some((p) => p.x === 14 && p.y === 10)).toBe(true);
  });

  it('stops where it meets another river', () => {
    const g = grid(40, 40, (_x, y) => 40 - y, (_x, y) => y >= 38, (x, y) => y === 20 && x > 5);
    const r = ok(traceDownhill({ ...g, sx: 20, sy: 2 }));
    expect(r.outlet).toBe('join');
    expect(r.path.at(-1)).toEqual({ x: 20, y: 20 });
  });

  it('ignores water right at the source when asked', () => {
    const g = grid(40, 40, (_x, y) => 40 - y, (_x, y) => y >= 38, (_x, y) => y === 4); // water one row below
    expect(ok(traceDownhill({ ...g, sx: 20, sy: 3 })).outlet).toBe('join');
    expect(ok(traceDownhill({ ...g, sx: 20, sy: 3, ignoreJoinsRadius: 2 })).outlet).toBe('sea');
  });

  it('takes the straight shortest way on flat ground', () => {
    const g = grid(50, 30, () => 0, (x) => x >= 45);
    const r = ok(traceDownhill({ ...g, sx: 5, sy: 15 }));
    expect(r.path).toHaveLength(41);
    for (const p of r.path) expect(p.y).toBe(15);
    expect(simplifyPath(r.path, 0.75)).toEqual([{ x: 5, y: 15 }, { x: 45, y: 15 }]);
  });

  it('flows off the edge of a flat map only', () => {
    const g = { ...grid(20, 20, () => 5, () => false), height: new Float32Array(400).fill(5) };
    expect(ok(traceDownhill({ ...g, sx: 2, sy: 10 })).outlet).toBe('edge');
    const r = traceDownhill({ ...g, sx: 2, sy: 10, wrapX: true });
    expect(r.status).toBe('no-outlet');
  });

  it('crosses the seam on a globe, unwrapped', () => {
    // Sea in the columns just right of x = 0; the source is near the right edge.
    const g = grid(60, 20, () => 1, (x) => x >= 3 && x <= 6, null, false);
    const r = ok(traceDownhill({ ...g, sx: 55, sy: 10, wrapX: true }));
    expect(r.outlet).toBe('sea');
    expect(r.path.at(-1)!.x).toBe(63); // = x 3 one period on
    for (let i = 1; i < r.path.length; i++) expect(Math.abs(r.path[i].x - r.path[i - 1].x)).toBeLessThanOrEqual(1);
    expect(wrapPoints(r.path, 60).at(-1)).toEqual({ x: 3, y: 10 });
  });

  it('says so when the click is on the sea', () => {
    const g = grid(10, 10, () => 0, () => true);
    expect(traceDownhill({ ...g, sx: 5, sy: 5 }).status).toBe('sea');
  });

  it('is deterministic', () => {
    const noise = (x: number, y: number) => ((Math.imul(x * 73856093, 1) ^ Math.imul(y * 19349663, 1)) >>> 0) % 50;
    const g = grid(80, 60, (x, y) => noise(x, y) + (60 - y) * 2, (_x, y) => y >= 55);
    const input: DownhillInput = { ...g, sx: 40, sy: 5 };
    const a = ok(traceDownhill(input));
    const b = ok(traceDownhill(input));
    expect(b.path).toEqual(a.path);
    expect(a.path.at(-1)!.y).toBe(55);
  });
});

describe('simplifyPath', () => {
  it('keeps the ends and the corners', () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 0 },
      { x: 3, y: 0 },
      { x: 3, y: 1 },
      { x: 3, y: 2 },
    ];
    expect(simplifyPath(pts, 0.5)).toEqual([{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 2 }]);
  });
});
