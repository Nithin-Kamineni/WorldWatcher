import { describe, expect, it } from 'vitest';
import {
  GLOBE_HOME,
  GLOBE_MAX_LAT,
  GlobeCamera,
  angularDistance,
  globeBasis,
  globeScreenPerImagePx,
  globeZoomForFlat,
  imageToLonLat,
  lonDelta,
  lonLatToImage,
  lonLatToVec,
  quatConjugate,
  quatFromBasis,
  rotateVec,
  tangentCamera,
  vecToLonLat,
  wrapImageX,
  wrapLon,
} from './globeMath';
import { GlobeDirtyTiles, globeTextureCap, globeTextureSize, mippedRgbaBytes } from './globeDirty';

const W = 8192;
const H = 4096;

function camera(lon = 0, lat = 0, zoom = 1, w = 1600, h = 900): GlobeCamera {
  const c = new GlobeCamera();
  c.setViewport(w, h);
  c.lookAt(lon, lat, zoom);
  return c;
}

describe('angles and image px', () => {
  it('wraps longitude into [-180, 180)', () => {
    expect(wrapLon(180)).toBe(-180);
    expect(wrapLon(-180)).toBe(-180);
    expect(wrapLon(190)).toBeCloseTo(-170);
    expect(wrapLon(-190)).toBeCloseTo(170);
    expect(wrapLon(720 + 45)).toBeCloseTo(45);
    expect(lonDelta(-170, 170)).toBeCloseTo(20);
    expect(lonDelta(170, -170)).toBeCloseTo(-20);
  });

  it('maps image px <-> lon/lat (centre = 0,0; x = 0 is the seam at -180; poles at y = 0 / H)', () => {
    expect(imageToLonLat(W / 2, H / 2, W, H)).toEqual({ lon: 0, lat: 0 });
    expect(imageToLonLat(0, 0, W, H)).toEqual({ lon: -180, lat: 90 });
    expect(imageToLonLat(W, H, W, H)).toEqual({ lon: -180, lat: -90 }); // x = W wraps to the seam
    expect(lonLatToImage({ lon: 0, lat: 0 }, W, H)).toEqual({ x: W / 2, y: H / 2 });
    expect(lonLatToImage({ lon: 180, lat: 90 }, W, H)).toEqual({ x: 0, y: 0 });
    expect(lonLatToImage({ lon: 90, lat: -45 }, W, H)).toEqual({ x: W * 0.75, y: H * 0.75 });
  });

  it('round-trips image px through lon/lat everywhere, seam and poles included', () => {
    for (const [x, y] of [
      [0, 0],
      [0.5, 1000],
      [W - 0.5, 1000],
      [1234.25, 2048],
      [W / 2, 1],
      [7000, H - 1],
      [W - 1e-6, H / 2],
    ]) {
      const ll = imageToLonLat(x, y, W, H);
      const p = lonLatToImage(ll, W, H);
      expect(Math.abs(wrapImageX(p.x - x + W / 2, W) - W / 2)).toBeLessThan(1e-6);
      expect(p.y).toBeCloseTo(y, 6);
    }
  });

  it('wraps image x', () => {
    expect(wrapImageX(-1, W)).toBe(W - 1);
    expect(wrapImageX(W, W)).toBe(0);
    expect(wrapImageX(W + 5, W)).toBe(5);
  });

  it('vec <-> lon/lat, and the poles report lon 0', () => {
    for (const [lon, lat] of [
      [0, 0],
      [90, 0],
      [-135, 45],
      [179.9, -60],
    ]) {
      const ll = vecToLonLat(lonLatToVec(lon, lat));
      expect(ll.lon).toBeCloseTo(lon, 9);
      expect(ll.lat).toBeCloseTo(lat, 9);
    }
    expect(vecToLonLat([0, 0, 1])).toEqual({ lon: 0, lat: 90 });
    expect(vecToLonLat([0, 0, -2]).lat).toBeCloseTo(-90);
    expect(angularDistance({ lon: 0, lat: 0 }, { lon: 90, lat: 0 })).toBeCloseTo(90);
    expect(angularDistance({ lon: 179, lat: 0 }, { lon: -179, lat: 0 })).toBeCloseTo(2);
  });
});

describe('rotation', () => {
  it('the basis is orthonormal and right-handed, north up', () => {
    for (const [lon, lat] of [
      [0, 0],
      [37, 20],
      [-150, -70],
      [180, 88],
    ]) {
      const b = globeBasis(lon, lat);
      const dot = (a: number[], c: number[]) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
      expect(dot(b.east, b.east)).toBeCloseTo(1);
      expect(dot(b.north, b.north)).toBeCloseTo(1);
      expect(dot(b.forward, b.forward)).toBeCloseTo(1);
      expect(dot(b.east, b.north)).toBeCloseTo(0);
      expect(dot(b.east, b.forward)).toBeCloseTo(0);
      expect(dot(b.north, b.forward)).toBeCloseTo(0);
      // east x north = forward
      const c = [b.east[1] * b.north[2] - b.east[2] * b.north[1], b.east[2] * b.north[0] - b.east[0] * b.north[2], b.east[0] * b.north[1] - b.east[1] * b.north[0]];
      expect(dot(c, b.forward)).toBeCloseTo(1);
      // north up: the north axis has no negative z (it points toward the pole)
      expect(b.north[2]).toBeGreaterThanOrEqual(0);
    }
  });

  it('the camera quaternion takes the centre point to the viewer and its inverse brings it back', () => {
    for (const [lon, lat] of [
      [0, 20],
      [123, -45],
      [-179, 80],
      [90, 0],
    ]) {
      const cam = camera(lon, lat);
      const q = cam.quaternion;
      expect(Math.hypot(...q)).toBeCloseTo(1);
      const f = lonLatToVec(lon, lat);
      const v = rotateVec(q, f);
      expect(v[0]).toBeCloseTo(0, 9);
      expect(v[1]).toBeCloseTo(0, 9);
      expect(v[2]).toBeCloseTo(1, 9);
      // north of the centre goes up on screen
      const up = rotateVec(q, lonLatToVec(lon, Math.min(89, lat + 1)));
      expect(up[1]).toBeGreaterThan(0);
      const back = rotateVec(quatConjugate(q), [0, 0, 1]);
      expect(back[0]).toBeCloseTo(f[0], 9);
      expect(back[1]).toBeCloseTo(f[1], 9);
      expect(back[2]).toBeCloseTo(f[2], 9);
    }
    // quatFromBasis of the identity basis is the identity
    expect(quatFromBasis({ east: [1, 0, 0], north: [0, 1, 0], forward: [0, 0, 1] })).toEqual([0, 0, 0, 1]);
  });
});

describe('GlobeCamera projection', () => {
  it('the screen centre is the camera centre; off the sphere is null', () => {
    const cam = camera(25, 20);
    const ll = cam.screenToLonLat(800, 450)!;
    expect(ll.lon).toBeCloseTo(25, 9);
    expect(ll.lat).toBeCloseTo(20, 9);
    const r = cam.radius();
    expect(r).toBeCloseTo(0.42 * 900);
    expect(cam.screenToLonLat(800 + r + 1, 450)).toBeNull();
    expect(cam.screenToLonLat(0, 0)).toBeNull();
    expect(cam.screenToImage(0, 0, W, H)).toBeNull();
    expect(cam.screenToLonLat(800 + r - 0.5, 450)).not.toBeNull();
  });

  it('screen -> lon/lat -> screen round-trips on the visible side', () => {
    const cam = camera(-60, 35, 2.5);
    for (const [sx, sy] of [
      [800, 450],
      [700, 300],
      [1100, 620],
      [400, 450],
      [800, 100],
    ]) {
      const ll = cam.screenToLonLat(sx, sy);
      if (!ll) continue;
      const s = cam.lonLatToScreen(ll.lon, ll.lat);
      expect(s.depth).toBeGreaterThan(0);
      expect(s.x).toBeCloseTo(sx, 6);
      expect(s.y).toBeCloseTo(sy, 6);
    }
  });

  it('screen -> image px -> screen round-trips, across the seam', () => {
    // Looking straight at the seam: half the view is near x = W, half near x = 0.
    const cam = camera(180, 0, 3);
    const left = cam.screenToImage(780, 450, W, H)!;
    const right = cam.screenToImage(820, 450, W, H)!;
    expect(left.x).toBeGreaterThan(W - 200);
    expect(right.x).toBeLessThan(200);
    for (const p of [left, right]) {
      const s = cam.imageToScreen(p.x, p.y, W, H);
      expect(s.depth).toBeGreaterThan(0.99);
    }
    expect(cam.imageToScreen(left.x, left.y, W, H).x).toBeCloseTo(780, 6);
    expect(cam.imageToScreen(right.x, right.y, W, H).x).toBeCloseTo(820, 6);
  });

  it('the far side has negative depth (pins there are hidden)', () => {
    const cam = camera(0, 0);
    expect(cam.lonLatToScreen(180, 0).depth).toBeCloseTo(-1);
    expect(cam.lonLatToScreen(0, 0).depth).toBeCloseTo(1);
    expect(cam.lonLatToScreen(90, 0).depth).toBeCloseTo(0);
  });

  it('pole cases: the north pole is above the centre and maps to the top row', () => {
    const cam = camera(40, 60);
    const pole = cam.lonLatToScreen(0, 90);
    expect(pole.depth).toBeGreaterThan(0);
    expect(pole.x).toBeCloseTo(800, 6); // straight up the screen: north up
    expect(pole.y).toBeLessThan(450);
    const img = cam.screenToImage(pole.x, pole.y + 1e-9, W, H)!;
    expect(img.y).toBeLessThan(1);
    // the camera never centres past GLOBE_MAX_LAT
    cam.lookAt(0, 95);
    expect(cam.lat).toBe(GLOBE_MAX_LAT);
    const top = cam.screenToLonLat(800, 450 - cam.radius() * 0.01)!;
    expect(top.lat).toBeGreaterThan(GLOBE_MAX_LAT);
  });
});

describe('GlobeCamera navigation', () => {
  it('drag: right turns the globe east-to-west under the pointer, down shows the north', () => {
    const cam = camera(0, 0);
    const r = cam.radius();
    cam.dragBy(r * (Math.PI / 180) * 10, 0);
    expect(cam.lon).toBeCloseTo(-10, 6);
    cam.dragBy(0, r * (Math.PI / 180) * 5);
    expect(cam.lat).toBeCloseTo(5, 6);
    // a point at the centre follows the pointer for a small drag
    const before = cam.screenToLonLat(800, 450)!;
    cam.dragBy(20, 0);
    const moved = cam.lonLatToScreen(before.lon, before.lat);
    expect(moved.x).toBeCloseTo(820, 0);
    // latitude clamps short of the pole
    cam.dragBy(0, r * 10);
    expect(cam.lat).toBe(GLOBE_MAX_LAT);
  });

  it('inertia: a fling keeps turning and decays to a stop; a stale release does not fling', () => {
    const cam = camera(0, 0);
    for (let t = 0; t <= 80; t += 16) cam.dragBy(-12, 0, t);
    cam.release(90);
    const lon0 = cam.lon;
    expect(cam.step(16)).toBe(true);
    expect(cam.lon).toBeGreaterThan(lon0);
    let frames = 0;
    while (cam.step(16) && frames < 2000) frames++;
    expect(frames).toBeLessThan(2000);
    expect(cam.moving).toBe(false);

    const still = camera(0, 0);
    for (let t = 0; t <= 80; t += 16) still.dragBy(-12, 0, t);
    still.release(500); // held still before letting go
    expect(still.step(16)).toBe(false);
  });

  it('wheel zoom clamps from the whole globe to ~1/12 of the circumference across the width', () => {
    const cam = camera(0, 0);
    cam.zoomAt(800, 450, 0.1);
    expect(cam.zoom).toBe(1);
    for (let i = 0; i < 100; i++) cam.zoomAt(800, 450, 1.5);
    expect(cam.zoom).toBeCloseTo(cam.maxZoom());
    const circumference = 2 * Math.PI * cam.radius();
    expect(circumference / 12).toBeCloseTo(1600, 6);
  });

  it('wheel zoom keeps the point under the cursor', () => {
    const cam = camera(10, 10, 1.5);
    const before = cam.screenToLonLat(1000, 380)!;
    cam.zoomAt(1000, 380, 1.4);
    const after = cam.screenToLonLat(1000, 380)!;
    expect(Math.abs(lonDelta(after.lon, before.lon))).toBeLessThan(0.05);
    expect(Math.abs(after.lat - before.lat)).toBeLessThan(0.05);
  });

  it('double-click centres the point (eased); Home goes back to the default view', () => {
    const cam = camera(0, 0);
    const target = cam.screenToLonLat(1000, 300)!;
    expect(cam.centreOn(1000, 300)).toBe(true);
    for (let i = 0; i < 200 && cam.step(16); i++);
    expect(cam.lon).toBeCloseTo(target.lon, 1);
    expect(cam.lat).toBeCloseTo(target.lat, 1);
    expect(cam.centreOn(5, 5)).toBe(false);
    cam.zoomAt(800, 450, 3);
    cam.home();
    for (let i = 0; i < 200 && cam.step(16); i++);
    expect(cam.lon).toBeCloseTo(GLOBE_HOME.lon, 3);
    expect(cam.lat).toBeCloseTo(GLOBE_HOME.lat, 3);
    expect(cam.zoom).toBeCloseTo(GLOBE_HOME.zoom, 3);
  });

  it('easing across the seam takes the short way round', () => {
    const cam = camera(170, 0);
    cam.easeTo(-170, 0);
    cam.step(16);
    expect(cam.lon > 170 || cam.lon < -170).toBe(true);
  });
});

describe('flat <-> globe cameras', () => {
  it('the tangent camera puts the globe centre at the screen centre at the globe scale', () => {
    const cam = camera(25, 20, 2);
    const t = tangentCamera(cam, W, H);
    const c = lonLatToImage({ lon: 25, lat: 20 }, W, H);
    expect(c.x * t.zoom + t.x).toBeCloseTo(800, 6);
    expect(c.y * t.zoom + t.y).toBeCloseTo(450, 6);
    expect(t.zoom).toBeCloseTo(globeScreenPerImagePx(cam, H));
    // one image px north of the centre is ~zoom screen px up on the globe too
    const up = cam.imageToScreen(c.x, c.y - 10, W, H);
    expect(450 - up.y).toBeCloseTo(10 * t.zoom, 1);
  });

  it('globeZoomForFlat inverts the tangent scale (clamped)', () => {
    const cam = camera(0, 0, 3);
    const t = tangentCamera(cam, W, H);
    expect(globeZoomForFlat(cam, t.zoom, H)).toBeCloseTo(3, 6);
    expect(globeZoomForFlat(cam, 1e-6, H)).toBe(1);
    expect(globeZoomForFlat(cam, 1e6, H)).toBeCloseTo(cam.maxZoom());
  });
});

describe('globe texture bookkeeping', () => {
  it('sizes: 8192 on a high profile, 4096 otherwise, Governor steps 1 / 3 drop it; never upscaled', () => {
    expect(globeTextureCap(true, 0)).toBe(8192);
    expect(globeTextureCap(false, 0)).toBe(4096);
    expect(globeTextureCap(true, 1)).toBe(4096);
    expect(globeTextureCap(true, 2)).toBe(4096); // GlobeView ignores step 2 (it would flap)
    expect(globeTextureCap(true, 3)).toBe(2048);
    expect(globeTextureSize(16384, 8192, 8192, 16384)).toEqual({ width: 8192, height: 4096 });
    expect(globeTextureSize(4096, 2048, 8192, 16384)).toEqual({ width: 4096, height: 2048 });
    expect(globeTextureSize(8192, 4096, 8192, 4096)).toEqual({ width: 4096, height: 2048 });
    expect(mippedRgbaBytes(8192, 4096)).toBe(Math.round(8192 * 4096 * 4 * (4 / 3)));
  });

  it('marks the texture tiles an image rect touches and orders them by priority', () => {
    const t = new GlobeDirtyTiles(4096, 2048, W, H, 1024);
    expect(t.cols).toBe(4);
    expect(t.rows).toBe(2);
    expect(t.full).toBe(true);
    expect(t.size).toBe(8);
    t.doneAll();
    expect(t.pending).toBe(false);
    // image (100..300, 100..300) at scale 0.5 -> texture (50..150): tile 0 only
    expect(t.markImageRect({ x: 100, y: 100, width: 200, height: 200 })).toBe(1);
    // across the middle: 4 tiles
    expect(t.markImageRect({ x: 4000, y: 2000, width: 300, height: 300 })).toBe(4);
    expect(t.size).toBe(5); // tile 0 + tiles 1, 2, 5, 6
    const order = t.ordered((k) => -k);
    expect(order[0]).toBe(0);
    expect(t.tileRect(order[0])).toEqual({ key: 0, x: 0, y: 0, width: 1024, height: 1024 });
    for (const k of order) t.done(k);
    expect(t.pending).toBe(false);
    // padding grows the rect; out-of-range clamps; a bad rect means "everything"
    expect(t.markImageRect({ x: 0, y: 0, width: 10, height: 10 }, 2048)).toBe(4);
    t.doneAll();
    expect(t.markImageRect({ x: -5000, y: -5000, width: 100000, height: 100000 })).toBe(8);
    t.doneAll();
    t.markImageRect({ x: NaN, y: 0, width: 1, height: 1 });
    expect(t.full).toBe(true);
  });

  it('tile centres are in image px', () => {
    const t = new GlobeDirtyTiles(4096, 2048, W, H, 1024);
    expect(t.tileCentreImage(0)).toEqual({ x: 1024, y: 1024 });
    expect(t.tileCentreImage(7)).toEqual({ x: 7168, y: 3072 });
  });
});

describe('GlobeDirtyTiles.nextBatch (PERF-GLOBE-PAINT)', () => {
  const mk = () => {
    const t = new GlobeDirtyTiles(8192, 4096, 8192, 4096, 1024); // 8 x 4 tiles
    t.doneAll();
    return t;
  };
  it('merges neighbouring dirty tiles into one box and leaves the rest', () => {
    const t = mk();
    t.markImageRect({ x: 1000, y: 1000, width: 60, height: 60 }); // tiles (0,0) (1,0) (0,1) (1,1)
    t.markImageRect({ x: 6000, y: 3000, width: 10, height: 10 }); // tile (5,2)
    const b = t.nextBatch((k) => (k === 9 ? 10 : 0))!; // tile (1,1) is the best
    expect({ x: b.x, y: b.y, width: b.width, height: b.height }).toEqual({ x: 0, y: 0, width: 2048, height: 2048 });
    expect(b.keys.sort((a, c) => a - c)).toEqual([0, 1, 8, 9]);
    for (const k of b.keys) t.done(k);
    const c = t.nextBatch(() => 0)!;
    expect({ x: c.x, y: c.y, width: c.width, height: c.height, keys: c.keys }).toEqual({ x: 5120, y: 2048, width: 1024, height: 1024, keys: [21] });
    t.done(21);
    expect(t.nextBatch(() => 0)).toBeNull();
  });
  it('a horizontal pair is a 2x1 box; a lone tile stays 1x1; the right edge is never crossed', () => {
    const t = mk();
    t.markImageRect({ x: 3000, y: 100, width: 200, height: 10 }); // tiles (2,0) (3,0)
    const b = t.nextBatch(() => 0)!;
    expect({ x: b.x, y: b.y, width: b.width, height: b.height }).toEqual({ x: 2048, y: 0, width: 2048, height: 1024 });
    const e = mk();
    e.markImageRect({ x: 8100, y: 100, width: 10, height: 10 });
    const f = e.nextBatch(() => 0)!;
    expect({ x: f.x, width: f.width, keys: f.keys }).toEqual({ x: 7168, width: 1024, keys: [7] });
  });
});
