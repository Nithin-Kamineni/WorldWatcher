import { describe, expect, it } from 'vitest';
import { rotateVec, screenNudgeToLocal, toLocalVector, toVisualVector } from './floorTransform';

describe('toLocalVector', () => {
  it('is the identity on an untransformed floor', () => {
    expect(toLocalVector(3, -4, {})).toEqual({ x: 3, y: -4 });
  });

  it('undoes a flip on each axis', () => {
    expect(toLocalVector(3, 4, { flippedHorizontal: true })).toEqual({ x: -3, y: 4 });
    expect(toLocalVector(3, 4, { flippedVertical: true })).toEqual({ x: 3, y: -4 });
  });

  it('is the inverse of the rotation the floor renders with', () => {
    const local = toLocalVector(10, 0, { rotation: 90 });
    const back = rotateVec(local.x, local.y, 90);
    expect(back.x).toBeCloseTo(10);
    expect(back.y).toBeCloseTo(0);
  });
});

describe('screenNudgeToLocal', () => {
  it('moves one cell in screen direction on a plain floor', () => {
    expect(screenNudgeToLocal(0, -1, 50, {})).toEqual({ x: 0, y: -50 });
    expect(screenNudgeToLocal(1, 0, 50, {})).toEqual({ x: 50, y: 0 });
  });

  it('maps screen-up through a 90deg rotation, with exact integers', () => {
    // Rendered = rotate(local, 90): local (-50, 0) renders at (0, -50), i.e. up on screen.
    expect(screenNudgeToLocal(0, -1, 50, { rotation: 90 })).toEqual({ x: -50, y: 0 });
  });

  it('maps through 180 and 270 and a flip without leaving -0 behind', () => {
    expect(screenNudgeToLocal(1, 0, 50, { rotation: 180 })).toEqual({ x: -50, y: 0 });
    expect(screenNudgeToLocal(1, 0, 50, { rotation: 270 })).toEqual({ x: 0, y: 50 });
    expect(Object.is(screenNudgeToLocal(0, -1, 50, { flippedHorizontal: true }).x, -0)).toBe(false);
  });
});

describe('toVisualVector', () => {
  it('inverts toLocalVector for every rotation and flip', () => {
    for (const rotation of [0, 90, 180, 270]) {
      for (const flippedHorizontal of [false, true]) {
        for (const flippedVertical of [false, true]) {
          const t = { rotation, flippedHorizontal, flippedVertical };
          const local = toLocalVector(7, -3, t);
          const back = toVisualVector(local.x, local.y, t);
          expect(back.x).toBeCloseTo(7);
          expect(back.y).toBeCloseTo(-3);
        }
      }
    }
  });
});
