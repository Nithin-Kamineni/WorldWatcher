import { describe, expect, it } from 'vitest';
import { Camera, MAX_ZOOM, MIN_ZOOM, clampZoom } from './Camera';

describe('Camera', () => {
  it('round-trips screen <-> world', () => {
    const cam = new Camera();
    cam.set(100, -50, 2.5);
    const w = cam.screenToWorld({ x: 640, y: 360 });
    const s = cam.worldToScreen(w);
    expect(s.x).toBeCloseTo(640);
    expect(s.y).toBeCloseTo(360);
  });

  it('zoomAt keeps the world point under the cursor fixed', () => {
    const cam = new Camera();
    cam.set(13, 27, 0.4);
    const cursor = { x: 500, y: 300 };
    const before = cam.screenToWorld(cursor);
    cam.zoomAt(cursor, 3);
    const after = cam.screenToWorld(cursor);
    expect(cam.zoom).toBeCloseTo(1.2);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  it('clamps zoom to 3%..800% and does not move when already at the limit', () => {
    const cam = new Camera();
    cam.zoomAt({ x: 0, y: 0 }, 1000);
    expect(cam.zoom).toBe(MAX_ZOOM);
    const v = cam.version;
    cam.zoomAt({ x: 10, y: 10 }, 2);
    expect(cam.version).toBe(v);
    cam.zoomAt({ x: 0, y: 0 }, 1e-9);
    expect(cam.zoom).toBe(MIN_ZOOM);
    expect(clampZoom(NaN)).toBe(MIN_ZOOM);
  });

  it('fit contain-fits and centres an 8192² world', () => {
    const cam = new Camera();
    cam.fit({ x: 0, y: 0, width: 8192, height: 8192 }, 1600, 900, 50);
    expect(cam.zoom).toBeCloseTo(800 / 8192);
    const centre = cam.worldToScreen({ x: 4096, y: 4096 });
    expect(centre.x).toBeCloseTo(800);
    expect(centre.y).toBeCloseTo(450);
  });

  it('visibleWorldRect matches the viewport', () => {
    const cam = new Camera();
    cam.set(-200, -100, 2);
    expect(cam.visibleWorldRect(800, 600)).toEqual({ x: 100, y: 50, width: 400, height: 300 });
  });

  it('bumps version on change only', () => {
    const cam = new Camera();
    const v = cam.version;
    cam.panBy(0, 0);
    expect(cam.version).toBe(v);
    cam.panBy(1, 0);
    expect(cam.version).toBe(v + 1);
  });
});
