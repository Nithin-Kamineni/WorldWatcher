/** Plan/10 GLB-S3: the exact spherical-cap dab (`Dab.sphere`, engine/sphereCap.ts). The round and
 * ellipse dabs' goldens live in maskTilesEllipse.test.ts and are untouched by it. */
import { describe, expect, it } from 'vitest';
import { SparseMaskTiles } from './maskTiles';
import { SphereCap, capHalfWidthMask, sphereDistance } from './sphereCap';
import type { DabTip } from './dabTip';

const W = 2048;
const H = 1024;
/** A 2:1 globe store at 1:2. */
const mk = () => new SparseMaskTiles({ width: W, height: H, scale: 0.5, tileSize: 128 });
const hashNoise = (wx: number, wy: number) => {
  let h = Math.imul(Math.floor(wx) | 0, 0x27d4eb2d) ^ Math.imul(Math.floor(wy) | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  return ((h & 0xffff) / 65535) * 2 - 1;
};
/** Row y (world px) at latitude `lat` degrees. */
const rowAt = (lat: number) => ((90 - lat) / 180) * H;
/** Every painted world point (pixel centre) of a store, as [x, y, value]. */
function painted(t: SparseMaskTiles): Array<[number, number, number]> {
  const out: Array<[number, number, number]> = [];
  for (const [key, tile] of t.entries()) {
    const tx = key % 65536;
    const ty = Math.floor(key / 65536);
    for (let i = 0; i < tile.length; i++)
      if (tile[i]) out.push([(tx * t.tileSize + (i % t.tileSize) + 0.5) / t.scale, (ty * t.tileSize + Math.floor(i / t.tileSize) + 0.5) / t.scale, tile[i]]);
  }
  return out;
}

describe('SphereCap', () => {
  it('haversine distance = sphereDistance, and ~ the plain distance at the equator', () => {
    const cap = new SphereCap(500.25, 300.5, 80, W, H);
    for (const [px, py] of [
      [500, 300],
      [530, 310],
      [470, 260],
      [560, 370],
    ]) {
      expect(cap.dist(px, py)).toBeCloseTo(sphereDistance(500.25, 300.5, px + 0.5, py + 0.5, W, H), 6);
    }
    const eq = new SphereCap(1000.5, H / 2 - 0.5, 50, W, H);
    expect(eq.dist(1030, H / 2 - 1)).toBeCloseTo(30, 3);
    expect(eq.dist(1000, H / 2 + 30)).toBeCloseTo(31, 6);
  });

  it('local offsets have the distance as their length, east = +x, south = +y', () => {
    const cap = new SphereCap(1000, rowAt(70), 120, W, H);
    for (const [px, py] of [
      [1100, Math.round(rowAt(70))],
      [1000, Math.round(rowAt(70)) + 40],
      [930, Math.round(rowAt(75))],
    ]) {
      const [ex, ey] = cap.offset(px, py);
      expect(Math.hypot(ex, ey)).toBeCloseTo(cap.dist(px, py), 6);
    }
    expect(cap.offset(1100, Math.round(rowAt(70)))[0]).toBeGreaterThan(0);
    expect(cap.offset(1000, Math.round(rowAt(70)) + 40)[1]).toBeGreaterThan(0);
  });

  it('x extent: ~r at the equator, 1 / cos φ wider at mid latitudes, every longitude over a pole', () => {
    expect(capHalfWidthMask(H / 2, 50, W, H)).toBeCloseTo(51, 0);
    expect(capHalfWidthMask(rowAt(60), 20, W, H)).toBeGreaterThan(39);
    expect(capHalfWidthMask(rowAt(60), 20, W, H)).toBeLessThan(42);
    expect(capHalfWidthMask(rowAt(87), 30, W, H)).toBe(W / 2);
  });

  it('columns are one half-open period around the centre (a seam copy never shares a pixel)', () => {
    const a = new SphereCap(10, 5, 60, W, H); // over the north pole: every longitude
    const b = new SphereCap(10 + W, 5, 60, W, H);
    let both = 0;
    let either = 0;
    for (let px = 0; px < W; px++) {
      const ia = a.hav(px, 3) < Infinity;
      const ib = b.hav(px, 3) < Infinity;
      if (ia && ib) both++;
      if (ia || ib) either++;
    }
    expect(both).toBe(0);
    expect(either).toBe(W);
  });
});

describe('the sphere dab', () => {
  it('at the equator it is the round dab to within a pixel ring', () => {
    const round = mk();
    round.stampDab({ x: 1000, y: H / 2, radius: 60, hardness: 0.6, mode: 'add', strength: 1 });
    const cap = mk();
    cap.stampDab({ x: 1000, y: H / 2, radius: 60, hardness: 0.6, mode: 'add', strength: 1, sphere: true });
    const a = painted(round);
    const b = painted(cap);
    expect(Math.abs(a.length - b.length)).toBeLessThan(a.length * 0.03);
    let maxDiff = 0;
    for (const [x, y] of a) maxDiff = Math.max(maxDiff, Math.abs(round.sample(x, y) - cap.sample(x, y)));
    expect(maxDiff).toBeLessThanOrEqual(8);
  });

  it('every painted pixel is within r on the sphere, and every pixel well inside r is painted', () => {
    for (const lat of [0, 45, 72, 84]) {
      const y = rowAt(lat);
      const t = mk();
      // With its seam copies, as the brush writes it (each copy owns its own period of columns).
      for (const shift of [0, W, -W]) t.stampDab({ x: 700 + shift, y, radius: 50, hardness: 0.98, mode: 'add', strength: 1, sphere: true });
      const pts = painted(t);
      expect(pts.length, `lat ${lat}`).toBeGreaterThan(100);
      for (const [px, py] of pts) expect(sphereDistance(700, y, px, py, W, H), `lat ${lat}`).toBeLessThan(51);
      // A ring of points at 40 px (on the sphere) around the centre is all painted.
      for (let k = 0; k < 24; k++) {
        const b = (k / 24) * 2 * Math.PI;
        // Destination at angular distance 40 px along bearing b.
        const a = (40 / H) * Math.PI;
        const la0 = (lat * Math.PI) / 180;
        const la = Math.asin(Math.sin(la0) * Math.cos(a) + Math.cos(la0) * Math.sin(a) * Math.cos(b));
        const dl = Math.atan2(Math.sin(b) * Math.sin(a) * Math.cos(la0), Math.cos(a) - Math.sin(la0) * Math.sin(la));
        const qx = (((700 + (dl / (2 * Math.PI)) * W) % W) + W) % W;
        const qy = ((Math.PI / 2 - la) / Math.PI) * H;
        expect(t.sample(qx, qy), `lat ${lat} bearing ${k}`).toBe(255);
      }
    }
  });

  it('near a pole it is NOT the axis-aligned ellipse: it bulges poleward', () => {
    const y = rowAt(78);
    const r = 40;
    const ell = mk();
    ell.stampDab({ x: 1000, y, radius: r, hardness: 0.98, mode: 'add', strength: 1, stretchX: 1 / Math.cos((78 * Math.PI) / 180) });
    const cap = mk();
    cap.stampDab({ x: 1000, y, radius: r, hardness: 0.98, mode: 'add', strength: 1, sphere: true });
    // 30 px north of the centre the cap's row is wider than the ellipse's (~170 vs ~127 mask px),
    // 30 px south of it narrower (~106) - the cap is pear-shaped in the image.
    const width = (t: SparseMaskTiles, yy: number) => painted(t).filter(([, py]) => Math.abs(py - yy) < 1).length;
    expect(width(cap, y - 30)).toBeGreaterThan(width(ell, y - 30) * 1.25);
    expect(width(cap, y + 30)).toBeLessThan(width(ell, y + 30) * 0.9);
  });

  it('over the pole it covers every longitude of the polar rows', () => {
    const t = mk();
    // A cap over the pole spans one whole period around its centre; the seam copy (the brush's
    // globeDabCopies) writes the rest of the row.
    t.stampDab({ x: 300, y: 12, radius: 40, hardness: 0.9, mode: 'add', strength: 1, sphere: true });
    expect(t.sample(1700, 2)).toBe(0);
    t.stampDab({ x: 300 + W, y: 12, radius: 40, hardness: 0.9, mode: 'add', strength: 1, sphere: true });
    for (const x of [0, 300, 900, 1300, 1700, W - 1]) expect(t.sample(x, 2), String(x)).toBe(255);
    expect(t.sample(1300, 40)).toBe(0); // the far side only down to (40 - 12) px from the pole
  });

  it('a dab and its seam copy write disjoint pixels, together the whole cap', () => {
    const t = mk();
    t.stampDab({ x: 10, y: H / 2, radius: 50, hardness: 0.9, mode: 'add', strength: 1, sphere: true });
    t.stampDab({ x: 10 + W, y: H / 2, radius: 50, hardness: 0.9, mode: 'add', strength: 1, sphere: true });
    expect(t.sample(10, H / 2)).toBe(255);
    expect(t.sample(W - 30, H / 2)).toBe(255);
    expect(t.sample(W - 70, H / 2)).toBe(0);
    // Erase with the same pair leaves nothing.
    t.stampDab({ x: 10, y: H / 2, radius: 60, hardness: 0.999, mode: 'erase', strength: 1, sphere: true });
    t.stampDab({ x: 10 + W, y: H / 2, radius: 60, hardness: 0.999, mode: 'erase', strength: 1, sphere: true });
    expect(painted(t)).toHaveLength(0);
  });

  it('erase never creates tiles; rough edges and tips stay inside their reach', () => {
    const t = mk();
    t.stampDab({ x: 1000, y: rowAt(60), radius: 60, hardness: 0.5, mode: 'erase', strength: 1, sphere: true });
    expect(t.tileCount).toBe(0);
    const rough = mk();
    rough.stampDab({ x: 1000, y: rowAt(60), radius: 60, hardness: 0.4, mode: 'add', strength: 1, roughness: 0.6, noise: hashNoise, sphere: true });
    for (const [px, py] of painted(rough)) expect(sphereDistance(1000, rowAt(60), px, py, W, H)).toBeLessThan(60 * 1.24 + 1);
    const tip: DabTip = { size: 4, alpha: new Float32Array([0, 1, 1, 0, 1, 0.5, 0.5, 1, 1, 0.5, 0.5, 1, 0, 1, 1, 0]) };
    const tipped = mk();
    tipped.stampDab({ x: 1000, y: rowAt(70), radius: 64, hardness: 1, mode: 'add', strength: 1, tip, cos: 0.6, sin: 0.8, sphere: true });
    expect(tipped.tileCount).toBeGreaterThan(0);
    for (const [px, py] of painted(tipped)) expect(sphereDistance(1000, rowAt(70), px, py, W, H)).toBeLessThan(64 * Math.SQRT2 + 1);
  });

  it('golden hashes (new in GLB-S3: changing them changes every globe stroke)', () => {
    const a = mk();
    a.stampDab({ x: 600.25, y: rowAt(30), radius: 80, hardness: 0.6, mode: 'add', strength: 1, sphere: true });
    const b = mk();
    b.stampDab({ x: 1000, y: rowAt(75), radius: 70, hardness: 0.4, mode: 'add', strength: 0.9, roughness: 0.6, noise: hashNoise, sphere: true });
    const c = mk();
    c.stampDab({ x: 20, y: 10, radius: 50, hardness: 0.7, mode: 'add', strength: 1, sphere: true });
    const sums = [a, b, c].map((t) => [t.checksum(), t.tileCount]);
    expect(sums).toMatchInlineSnapshot(`
      [
        [
          2856278211,
          2,
        ],
        [
          424976186,
          4,
        ],
        [
          1108477373,
          5,
        ],
      ]
    `);
  });
});
