import { describe, expect, it } from 'vitest';
import { computeBackgroundFit, imagePointToStage, stagePointToImage } from './mapFit';
import {
  extendDraft,
  floorPivot,
  frameStage,
  hitPolyline,
  hitToken,
  isDraftBigEnough,
  screenToVisual,
  startDraft,
  toLocalPoint,
  toStoredShape,
  toVisualPoint,
  visualToScreen,
  zoomStageAt,
  type FloorTransform,
} from './mapCanvasMath';

const ORIENTATIONS: Array<Omit<FloorTransform, 'pivot'>> = [];
for (const rotation of [0, 90, 180, 270]) for (const fh of [false, true]) for (const fv of [false, true]) ORIENTATIONS.push({ rotation, flippedHorizontal: fh, flippedVertical: fv });

describe('stage <-> visual <-> screen <-> image, every orientation', () => {
  // A 3000x2000 image on a floor authored at 1600x900.
  const fit = computeBackgroundFit(1600, 900, 3000, 2000)!;
  const pivot = floorPivot(fit, 1600, 900);

  it('the pivot is the image centre, which is the authored canvas centre', () => {
    expect(pivot.x).toBeCloseTo(800);
    expect(pivot.y).toBeCloseTo(450);
  });

  for (const o of ORIENTATIONS) {
    it(`round-trips a point at rotation ${o.rotation}, flipH ${o.flippedHorizontal}, flipV ${o.flippedVertical}`, () => {
      const t: FloorTransform = { pivot, ...o };
      const view = frameStage({ width: 1280, height: 720 }, fit, { width: 1600, height: 900 }, o.rotation, pivot);
      const local = { x: 612.5, y: 301.25 };
      const screen = visualToScreen(toVisualPoint(local, t), view);
      const back = toLocalPoint(screenToVisual(screen, view), t);
      expect(back.x).toBeCloseTo(local.x, 6);
      expect(back.y).toBeCloseTo(local.y, 6);
      // ...and through image space, where walls and fog live.
      const img = stagePointToImage(back.x, back.y, fit);
      const st = imagePointToStage(img.x, img.y, fit);
      expect(st.x).toBeCloseTo(local.x, 6);
      expect(st.y).toBeCloseTo(local.y, 6);
    });
  }

  it('the pivot maps to itself under any orientation (rotating never moves the map centre)', () => {
    for (const o of ORIENTATIONS) {
      const p = toVisualPoint(pivot, { pivot, ...o });
      expect(p.x).toBeCloseTo(pivot.x);
      expect(p.y).toBeCloseTo(pivot.y);
    }
  });

  it('framing centres the image and swaps sides at 90/270 (C4), never changing the fit (F1.8)', () => {
    const flat = frameStage({ width: 1000, height: 1000 }, fit, { width: 1600, height: 900 }, 0, pivot);
    const side = frameStage({ width: 1000, height: 1000 }, fit, { width: 1600, height: 900 }, 90, pivot);
    const imgW = fit.imageWidth * fit.scale;
    const imgH = fit.imageHeight * fit.scale;
    expect(flat.scale).toBeCloseTo(1000 / imgW);
    expect(side.scale).toBeCloseTo(Math.min(1000 / imgH, 1000 / imgW));
    expect(visualToScreen(pivot, flat)).toEqual({ x: 500, y: 500 });
    expect(computeBackgroundFit(1600, 900, 3000, 2000)).toEqual(fit); // rotation is not an input
  });

  it('a floor with no image yet frames the authored canvas', () => {
    const v = frameStage({ width: 800, height: 450 }, null, { width: 1600, height: 900 }, 0, floorPivot(null, 1600, 900));
    expect(v.scale).toBeCloseTo(0.5);
    expect(v.x).toBeCloseTo(0);
  });
});

describe('zoom', () => {
  it('keeps the point under the cursor fixed and clamps to 0.2-5', () => {
    const v = { scale: 1, x: 30, y: -10 };
    const cursor = { x: 400, y: 300 };
    const before = screenToVisual(cursor, v);
    const z = zoomStageAt(v, cursor, 1.05);
    const after = screenToVisual(cursor, z);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
    expect(zoomStageAt(v, cursor, 99).scale).toBe(5);
    expect(zoomStageAt(v, cursor, 0.01).scale).toBe(0.2);
  });
});

describe('drafts', () => {
  it('a cone drafted on a rotated, flipped floor stores a direction that renders back the same', () => {
    const pivot = { x: 500, y: 500 };
    const t: FloorTransform = { pivot, rotation: 90, flippedHorizontal: true };
    const draft = extendDraft(startDraft('cone', { x: 600, y: 520 }, '#f00'), 80, 30);
    const stored = toStoredShape(draft, t);
    // The stored origin renders where the draft was drawn.
    const origin = toVisualPoint({ x: stored.x, y: stored.y }, t);
    expect(origin.x).toBeCloseTo(600);
    expect(origin.y).toBeCloseTo(520);
    expect(stored.radius).toBeCloseTo(draft.radius);
  });

  it('size thresholds match the Konva canvas (6 px)', () => {
    expect(isDraftBigEnough(extendDraft(startDraft('circle', { x: 0, y: 0 }, '#f00'), 5, 0))).toBe(false);
    expect(isDraftBigEnough(extendDraft(startDraft('circle', { x: 0, y: 0 }, '#f00'), 7, 0))).toBe(true);
    expect(isDraftBigEnough(extendDraft(startDraft('rectangle', { x: 0, y: 0 }, '#f00'), 20, 3))).toBe(false);
    expect(isDraftBigEnough(extendDraft(startDraft('line', { x: 0, y: 0 }, '#f00'), 0, 10))).toBe(true);
  });
});

describe('hit testing', () => {
  it('picks the topmost token (last drawn) under the point', () => {
    const tokens = [
      { id: 'a', x: 100, y: 100, size: 60 },
      { id: 'b', x: 120, y: 100, size: 60 },
    ];
    expect(hitToken(tokens, { x: 110, y: 100 })?.id).toBe('b');
    expect(hitToken(tokens, { x: 75, y: 100 })?.id).toBe('a');
    expect(hitToken(tokens, { x: 300, y: 300 })).toBeNull();
  });

  it('finds the nearest wall within tolerance', () => {
    const walls = [
      { id: 'w1', points: [0, 0, 100, 0] },
      { id: 'w2', points: [0, 10, 100, 10] },
    ];
    expect(hitPolyline(walls, { x: 50, y: 3 }, 7)?.id).toBe('w1');
    expect(hitPolyline(walls, { x: 50, y: 8 }, 7)?.id).toBe('w2');
    expect(hitPolyline(walls, { x: 50, y: 40 }, 7)).toBeNull();
  });
});
