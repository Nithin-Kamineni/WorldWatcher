import { describe, expect, it } from 'vitest';
import {
  computeBackgroundFit,
  computeBestFitRotation,
  gridBoundsFor,
  imagePointsToStage,
  imagePointToStage,
  stagePointToImage,
} from './mapFit';

describe('computeBackgroundFit', () => {
  it('contain-fits a wide image into the stage and centres it vertically', () => {
    // 2000x1000 into 1000x800: width-limited, scale 0.5 -> 1000x500, letterboxed by 150 top/bottom.
    const fit = computeBackgroundFit(1000, 800, 2000, 1000);
    expect(fit).toEqual({ scale: 0.5, x: 0, y: 150, imageWidth: 2000, imageHeight: 1000 });
  });

  it('contain-fits a tall image and centres it horizontally', () => {
    // 500x1000 into 1000x800: height-limited, scale 0.8 -> 400x800, pillarboxed by 300 each side.
    const fit = computeBackgroundFit(1000, 800, 500, 1000);
    expect(fit).toEqual({ scale: 0.8, x: 300, y: 0, imageWidth: 500, imageHeight: 1000 });
  });

  it('upscales a small image to fill the stage', () => {
    const fit = computeBackgroundFit(1000, 1000, 100, 50);
    expect(fit?.scale).toBe(10);
    expect(fit?.x).toBe(0);
    expect(fit?.y).toBe(250);
  });

  it('is the fit of the UNROTATED image - it takes no rotation, so turning a floor cannot rescale it (F1.8)', () => {
    // The old rule refitted 90/270 with sides swapped (here: min(1000/1000, 800/2000) = 0.4).
    // The fit must stay the unrotated contain-fit, so tokens placed against it do not slide.
    const fit = computeBackgroundFit(1000, 800, 2000, 1000);
    expect(fit?.scale).toBe(0.5);
    expect(fit?.scale).not.toBe(0.4);
  });

  it('a positive pinnedScale overrides the contain-fit scale and is still centred', () => {
    const fit = computeBackgroundFit(1000, 800, 2000, 1000, 0.4);
    expect(fit).toEqual({ scale: 0.4, x: 100, y: 200, imageWidth: 2000, imageHeight: 1000 });
  });

  it('a pinnedScale larger than contain-fit lets the image overhang the stage (negative origin)', () => {
    const fit = computeBackgroundFit(1000, 800, 2000, 1000, 1);
    expect(fit).toMatchObject({ scale: 1, x: -500, y: -100 });
  });

  it.each([0, -1, undefined])('ignores a non-positive / missing pinnedScale (%s)', (pinned) => {
    expect(computeBackgroundFit(1000, 800, 2000, 1000, pinned)?.scale).toBe(0.5);
  });

  it.each([
    [0, 800, 2000, 1000],
    [1000, 0, 2000, 1000],
    [1000, 800, 0, 1000],
    [1000, 800, 2000, -5],
    [Number.NaN, 800, 2000, 1000],
  ])('returns null for a degenerate size (%s, %s, %s, %s)', (sw, sh, iw, ih) => {
    expect(computeBackgroundFit(sw, sh, iw, ih)).toBeNull();
  });
});

describe('image <-> stage point conversion', () => {
  const fit = computeBackgroundFit(1280, 720, 3000, 2000, 0.37)!;

  it('maps the image corners onto the fitted rectangle', () => {
    expect(imagePointToStage(0, 0, fit)).toEqual({ x: fit.x, y: fit.y });
    const br = imagePointToStage(3000, 2000, fit);
    expect(br.x).toBeCloseTo(fit.x + 3000 * 0.37);
    expect(br.y).toBeCloseTo(fit.y + 2000 * 0.37);
  });

  it('round-trips image -> stage -> image', () => {
    for (const [px, py] of [[0, 0], [123.5, 456.25], [3000, 2000], [-40, 2500]]) {
      const s = imagePointToStage(px, py, fit);
      const back = stagePointToImage(s.x, s.y, fit);
      expect(back.x).toBeCloseTo(px, 9);
      expect(back.y).toBeCloseTo(py, 9);
    }
  });

  it('round-trips stage -> image -> stage', () => {
    const img = stagePointToImage(640, 360, fit);
    const s = imagePointToStage(img.x, img.y, fit);
    expect(s.x).toBeCloseTo(640, 9);
    expect(s.y).toBeCloseTo(360, 9);
  });

  it('imagePointsToStage converts a flat polyline pointwise, like imagePointToStage', () => {
    const pts = [10, 20, 300, 400, 2999, 1];
    const out = imagePointsToStage(pts, fit);
    expect(out).toHaveLength(6);
    for (let i = 0; i < pts.length; i += 2) {
      const p = imagePointToStage(pts[i], pts[i + 1], fit);
      expect(out[i]).toBeCloseTo(p.x);
      expect(out[i + 1]).toBeCloseTo(p.y);
    }
  });
});

describe('gridBoundsFor', () => {
  it('unrotated, with an image inside the canvas: just the canvas', () => {
    const fit = computeBackgroundFit(1000, 800, 2000, 1000);
    expect(gridBoundsFor(1000, 800, 0, fit)).toEqual({ minX: 0, minY: 0, maxX: 1000, maxY: 800 });
    expect(gridBoundsFor(1000, 800, undefined, null)).toEqual({ minX: 0, minY: 0, maxX: 1000, maxY: 800 });
  });

  it.each([90, 270])('at %i covers the canvas plus its rotated footprint about the centre', (rotation) => {
    // 1000x600 canvas, centre (500,300); rotated footprint is 600 wide x 1000 tall about it.
    expect(gridBoundsFor(1000, 600, rotation, null)).toEqual({ minX: 0, minY: -200, maxX: 1000, maxY: 800 });
  });

  it('180 is the same footprint as 0', () => {
    expect(gridBoundsFor(1000, 600, 180, null)).toEqual({ minX: 0, minY: 0, maxX: 1000, maxY: 600 });
  });

  it('includes an image that overhangs the canvas (pinned scale above contain-fit)', () => {
    const fit = computeBackgroundFit(1000, 800, 2000, 1000, 1)!; // 2000x1000 at (-500,-100)
    expect(gridBoundsFor(1000, 800, 0, fit)).toEqual({ minX: -500, minY: -100, maxX: 1500, maxY: 900 });
  });

  it('is the union of all three rectangles at 90 with an overhanging image', () => {
    const fit = computeBackgroundFit(1000, 600, 400, 3000, 1)!; // 400x3000 at (300,-1200)
    // canvas: x 0..1000, y 0..600. footprint: x 200..800, y -200..800. image: x 300..700, y -1200..1800.
    expect(gridBoundsFor(1000, 600, 90, fit)).toEqual({ minX: 0, minY: -1200, maxX: 1000, maxY: 1800 });
  });
});

describe('computeBestFitRotation', () => {
  it('keeps a landscape image at 0 in a landscape viewport', () => {
    expect(computeBestFitRotation(1600, 900, 2000, 1000)).toEqual({ rotation: 0, scale: 0.8 });
  });

  it('turns a portrait image 90 to fill a landscape viewport', () => {
    const best = computeBestFitRotation(1600, 900, 1000, 2000);
    expect(best.rotation).toBe(90);
    expect(best.scale).toBe(0.8);
  });
});
