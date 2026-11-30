import { describe, expect, it } from 'vitest';
import { GlobeCamera } from './globeMath';
import { densifyRing, drapeGrid, flatOverlayView, gridIndices, HORIZON_DEPTH, projectPolygon, projectRuns, type ImageProjector } from './overlayView';

const W = 4096;
const H = 2048;

function camera(lon = 0, lat = 0, zoom = 2, w = 1600, h = 900): GlobeCamera {
  const c = new GlobeCamera();
  c.setViewport(w, h);
  c.lookAt(lon, lat, zoom);
  return c;
}

/** The globe projector the overlays use (globeOverlayView, without an Editor). */
const globeProject =
  (cam: GlobeCamera): ImageProjector =>
  (x, y) => {
    const s = cam.imageToScreen(x, y, W, H);
    return s.depth > HORIZON_DEPTH ? { x: s.x, y: s.y } : null;
  };

/** Hides x in [a, b). */
const hideBand =
  (a: number, b: number): ImageProjector =>
  (x, y) =>
    x >= a && x < b ? null : { x, y };

describe('projectRuns', () => {
  it('maps every point when all show', () => {
    const r = projectRuns([0, 0, 10, 0, 20, 5], (x, y) => ({ x: x * 2, y: y * 2 }));
    expect(r.complete).toBe(true);
    expect(r.runs).toEqual([[0, 0, 20, 0, 40, 10]]);
  });

  it('splits at hidden points and drops single-point runs', () => {
    const xy = [0, 0, 10, 0, 50, 0, 60, 0, 100, 0, 110, 0];
    const r = projectRuns(xy, hideBand(40, 105));
    expect(r.complete).toBe(false);
    expect(r.runs).toEqual([[0, 0, 10, 0]]); // the lone (110, 0) after the gap is dropped
    const two = projectRuns([...xy, 120, 0], hideBand(40, 105));
    expect(two.runs).toEqual([[0, 0, 10, 0], [110, 0, 120, 0]]);
  });

  it('closes a whole ring, and stitches tail to head when only the middle is hidden', () => {
    const ring = [0, 0, 10, 0, 10, 10, 0, 10];
    expect(projectRuns(ring, (x, y) => ({ x, y }), true).runs).toEqual([[0, 0, 10, 0, 10, 10, 0, 10, 0, 0]]);
    // Hide (10, 10) only: tail [0, 10] continues into head [0, 0, 10, 0].
    const r = projectRuns(ring, (x, y) => (x === 10 && y === 10 ? null : { x, y }), true);
    expect(r.complete).toBe(false);
    expect(r.runs).toEqual([[0, 10, 0, 0, 10, 0]]);
  });

  it('leaves the far side of the globe out', () => {
    const cam = camera(0, 0);
    // A line along the equator all the way round: the near half shows, in ONE run.
    const xy: number[] = [];
    for (let x = 0; x <= W; x += 64) xy.push(x, H / 2);
    const r = projectRuns(xy, globeProject(cam));
    expect(r.complete).toBe(false);
    expect(r.runs.length).toBeGreaterThanOrEqual(1);
    for (const run of r.runs) for (let i = 0; i < run.length; i += 2) expect(Math.abs(run[i + 1] - 450)).toBeLessThan(1); // the equator through the centre
  });

  it('continues across the seam (image x past W is just further east)', () => {
    const cam = camera(180, 0); // the seam in the middle of the screen
    const p = globeProject(cam);
    const a = p(W - 10, H / 2)!;
    const b = p(W + 10, H / 2)!;
    const c = p(10, H / 2)!;
    expect(a.x).toBeLessThan(800);
    expect(b.x).toBeGreaterThan(800);
    expect(b.x).toBeCloseTo(c.x, 6);
  });
});

describe('projectPolygon / densifyRing', () => {
  it('is null when any corner is hidden', () => {
    expect(projectPolygon([0, 0, 10, 0, 10, 10], (x, y) => ({ x: x + 1, y }))).toEqual([1, 0, 11, 0, 11, 10]);
    expect(projectPolygon([0, 0, 50, 0, 10, 10], hideBand(40, 60))).toBeNull();
  });

  it('splits every edge, the closing one too', () => {
    const d = densifyRing([0, 0, 4, 0, 4, 4, 0, 4], 2);
    expect(d).toEqual([0, 0, 2, 0, 4, 0, 4, 2, 4, 4, 2, 4, 0, 4, 0, 2]);
  });
});

describe('flatOverlayView', () => {
  it('is the flat camera, keyed by its version', () => {
    const cam = { x: 100, y: -50, zoom: 2, version: 7 };
    const v = flatOverlayView({ camera: cam } as never);
    expect(v.globe).toBe(false);
    expect(v.scale).toBe(2);
    expect(v.key).toBe('f7');
    expect(v.project(10, 20)).toEqual({ x: 120, y: -10 });
  });
});

describe('draping the stamp ghost', () => {
  it('builds an n x n grid of triangles', () => {
    const idx = gridIndices(2);
    expect(idx.length).toBe(24);
    expect(Math.max(...idx)).toBe(8);
    expect([...idx.slice(0, 6)]).toEqual([0, 1, 4, 0, 4, 3]);
  });

  it('projects the rect corners where the globe puts them, and reports the horizon', () => {
    const cam = camera(0, 0);
    const out = new Float32Array(3 * 3 * 2);
    const rect = { x: W / 2 - 40, y: H / 2 - 30, width: 80, height: 60 };
    const minDepth = drapeGrid(out, rect, 2, (x, y) => cam.imageToScreen(x, y, W, H));
    expect(minDepth).toBeGreaterThan(0.99); // in the middle of the view
    const tl = cam.imageToScreen(rect.x, rect.y, W, H);
    const br = cam.imageToScreen(rect.x + 80, rect.y + 60, W, H);
    expect(out[0]).toBeCloseTo(tl.x, 3);
    expect(out[1]).toBeCloseTo(tl.y, 3);
    expect(out[16]).toBeCloseTo(br.x, 3);
    expect(out[17]).toBeCloseTo(br.y, 3);
    // Centre vertex on the screen centre (the rect is centred on the view's centre point).
    expect(out[8]).toBeCloseTo(800, 1);
    expect(out[9]).toBeCloseTo(450, 1);
    // Same rect a quarter of the way round: on the limb, depth ~0.
    const limb = drapeGrid(out, { ...rect, x: rect.x + W / 4 }, 2, (x, y) => cam.imageToScreen(x, y, W, H));
    expect(limb).toBeLessThan(0.05);
  });

  it('a ghost crossing the seam drapes continuously (no jump between columns)', () => {
    const cam = camera(180, 0);
    const out = new Float32Array(5 * 5 * 2);
    drapeGrid(out, { x: W - 40, y: H / 2 - 40, width: 80, height: 80 }, 4, (x, y) => cam.imageToScreen(x, y, W, H));
    const row = [0, 2, 4, 6, 8].map((i) => out[i]);
    for (let i = 1; i < row.length; i++) {
      const dx = row[i] - row[i - 1];
      expect(dx).toBeGreaterThan(0);
      expect(dx).toBeLessThan(200);
    }
  });
});
