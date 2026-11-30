import { describe, expect, it } from 'vitest';
import { cameraForDrag, cameraForMinimapPoint, canvasToMinimap, clampCentre, hitsViewport, minimapSize, minimapToCanvas, nextRefreshDelay, viewportRect } from './minimap';

const canvas = { width: 8192, height: 4096 };
const view = { width: 1600, height: 900 };

describe('minimap maths', () => {
  it('keeps the aspect with a 256 px long edge', () => {
    expect(minimapSize(canvas)).toEqual({ width: 256, height: 128, scale: 256 / 8192 });
    expect(minimapSize({ width: 3000, height: 6000 })).toMatchObject({ width: 128, height: 256 });
    expect(minimapSize({ width: 256, height: 1 })).toMatchObject({ width: 256, height: 1 });
  });

  it('maps canvas <-> minimap both ways', () => {
    const mini = minimapSize(canvas);
    expect(canvasToMinimap({ x: 4096, y: 2048 }, canvas, mini)).toEqual({ x: 128, y: 64 });
    expect(minimapToCanvas({ x: 64, y: 32 }, canvas, mini)).toEqual({ x: 2048, y: 1024 });
    const p = { x: 1234, y: 777 };
    const back = minimapToCanvas(canvasToMinimap(p, canvas, mini), canvas, mini);
    expect(back.x).toBeCloseTo(p.x, 6);
    expect(back.y).toBeCloseTo(p.y, 6);
  });

  it('turns the camera into a viewport rectangle and clips it', () => {
    const mini = minimapSize(canvas);
    // zoom 0.5, world (0,0) at screen (0,0): view shows 3200 x 1800 world px.
    const r = viewportRect({ x: 0, y: 0, zoom: 0.5 }, view, canvas, mini);
    expect(r.clipped).toEqual({ x: 0, y: 0, width: 100, height: 56.25 });
    // Panned so the view hangs off the left: clipped at 0.
    const off = viewportRect({ x: 400, y: 0, zoom: 0.5 }, view, canvas, mini);
    expect(off.unclipped.x).toBeLessThan(0);
    expect(off.clipped!.x).toBe(0);
    // Entirely off the canvas.
    expect(viewportRect({ x: 5000, y: 0, zoom: 0.5 }, view, canvas, mini).clipped).toBeNull();
  });

  it('clicking centres the view there; the centre is clamped to the canvas', () => {
    const mini = minimapSize(canvas);
    const cam = cameraForMinimapPoint({ x: 128, y: 64 }, { x: 0, y: 0, zoom: 0.5 }, view, canvas, mini);
    // World centre (4096, 2048) lands on the view centre (800, 450).
    expect(cam.x + 4096 * 0.5).toBeCloseTo(800);
    expect(cam.y + 2048 * 0.5).toBeCloseTo(450);
    const outside = cameraForMinimapPoint({ x: 400, y: -50 }, { x: 0, y: 0, zoom: 0.5 }, view, canvas, mini);
    expect((800 - outside.x) / 0.5).toBeCloseTo(8192);
    expect((450 - outside.y) / 0.5).toBeCloseTo(0);
    // A view wider than the canvas centres on it.
    expect(clampCentre({ x: 10, y: 10 }, { width: 9000, height: 100 }, canvas)).toEqual({ x: 4096, y: 10 });
  });

  it('dragging the rectangle moves the camera 1:1 on the minimap', () => {
    const mini = minimapSize(canvas);
    const start = { x: -1000, y: -500, zoom: 0.5 };
    const moved = cameraForDrag(start, 32, 16, view, canvas, mini);
    // 32 minimap px = 1024 world px = 512 screen px at zoom 0.5.
    expect(moved.x).toBeCloseTo(start.x - 512);
    expect(moved.y).toBeCloseTo(start.y - 256);
    expect(moved.zoom).toBe(0.5);
    expect(hitsViewport({ x: 10, y: 10 }, { x: 0, y: 0, width: 20, height: 20 })).toBe(true);
    expect(hitsViewport({ x: 30, y: 10 }, { x: 0, y: 0, width: 20, height: 20 })).toBe(false);
    expect(hitsViewport({ x: 30, y: 10 }, null)).toBe(false);
  });

  it('refreshes on idle at most every 2 s, never while current', () => {
    expect(nextRefreshDelay(10_000, 5_000, 6_000)).toBeNull();
    // Edited at 9.9 s, last render at 9 s: wait for the 2 s gap (11 s).
    expect(nextRefreshDelay(10_000, 9_900, 9_000)).toBe(1_000);
    // Rendered long ago: wait only for the settle after the edit.
    expect(nextRefreshDelay(10_000, 9_900, 0)).toBe(300);
    expect(nextRefreshDelay(20_000, 9_900, 0)).toBe(0);
  });
});
