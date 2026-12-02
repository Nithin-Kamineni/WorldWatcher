import { describe, expect, it } from 'vitest';
import { DEFAULT_HANDOUT_OPTIONS, handoutHash, makeHandout, type HandoutInput, type HandoutOptions, type MaskGrid } from './handout';
import { synthHandoutInput } from './handoutFixture';

const opts = (o: Partial<HandoutOptions> = {}): HandoutOptions => ({ ...DEFAULT_HANDOUT_OPTIONS, ...o });

function flat(W: number, H: number, rgb: [number, number, number]): HandoutInput {
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) rgba.set([...rgb, 255], i * 4);
  return { rgba, width: W, height: H };
}
function mask(w: number, h: number, fn: (u: number, v: number) => boolean): MaskGrid {
  const data = new Uint8Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) data[j * w + i] = fn((i + 0.5) / w, (j + 0.5) / h) ? 255 : 0;
  return { data, width: w, height: h };
}
const px = (r: { rgba: Uint8ClampedArray; width: number }, x: number, y: number) => Array.from(r.rgba.subarray((y * r.width + x) * 4, (y * r.width + x) * 4 + 4));

describe('makeHandout', () => {
  it('torn: the corners are cut away, the centre is opaque', () => {
    const r = makeHandout(flat(320, 200, [90, 140, 190]), opts({ torn: true }));
    for (const [x, y] of [[0, 0], [319, 0], [0, 199], [319, 199]]) expect(px(r, x, y)[3]).toBe(0);
    expect(px(r, 160, 100)[3]).toBe(255);
    const whole = makeHandout(flat(320, 200, [90, 140, 190]), opts({ torn: false }));
    expect(px(whole, 0, 0)[3]).toBe(255);
  });

  it('exploredOnly: the hidden half is paper, the explored half keeps the map', () => {
    const input = { ...flat(400, 260, [30, 70, 210]), explored: mask(25, 16, (u) => u < 0.5) };
    const r = makeHandout(input, opts({ age: 0.3, torn: false, sketchCoasts: false }));
    const [hr, hg, hb] = px(r, 340, 130);
    expect(hr).toBeGreaterThan(190); // parchment: warm and light
    expect(hr).toBeGreaterThan(hb + 20);
    expect(hg).toBeGreaterThan(hb);
    const [er, , eb] = px(r, 60, 130);
    expect(eb).toBeGreaterThan(er + 60); // still the blue map
    // off: the whole picture shows
    const all = makeHandout(input, opts({ age: 0.3, torn: false, exploredOnly: false }));
    expect(px(all, 340, 130)[2]).toBeGreaterThan(px(all, 340, 130)[0] + 60);
  });

  it('no explored mask = everything explored: no dragons', () => {
    const input = synthHandoutInput(400, 280, { explored: false });
    expect(makeHandout(input, opts()).dragons).toEqual([]);
    const withMask = synthHandoutInput(400, 280);
    expect(makeHandout(withMask, opts()).dragons.length).toBeGreaterThan(0);
    expect(makeHandout(withMask, opts({ dragons: false })).dragons).toEqual([]);
  });

  it('dragons prefer the sea, even when the hidden land is bigger', () => {
    // left third explored; of the hidden part, the top 60% is land and the bottom 40% sea
    const W = 900;
    const H = 600;
    const input: HandoutInput = { ...flat(W, H, [120, 150, 90]), explored: mask(60, 40, (u) => u < 0.33), land: mask(90, 60, (_u, v) => v < 0.6) };
    const r = makeHandout(input, opts());
    expect(r.dragons.length).toBeGreaterThan(0);
    for (const d of r.dragons) {
      expect(d.y / H).toBeGreaterThan(0.6);
      expect(d.x / W).toBeGreaterThan(0.33);
      expect(Math.abs(d.angle)).toBeLessThanOrEqual(0.25);
      expect(d.size).toBeGreaterThan(0);
    }
    // no sea hidden at all -> falls back to hidden land
    const allLand = makeHandout({ ...input, land: mask(90, 60, () => true) }, opts());
    expect(allLand.dragons.length).toBeGreaterThan(0);
  });

  it('is deterministic; the seed changes it', () => {
    const input = synthHandoutInput(300, 200);
    const a = handoutHash(makeHandout(input, opts({ mistakes: 0.5 })));
    expect(handoutHash(makeHandout(input, opts({ mistakes: 0.5 })))).toBe(a);
    expect(handoutHash(makeHandout(input, opts({ mistakes: 0.5, seed: 2 })))).not.toBe(a);
  });

  it('does not modify its input', () => {
    const input = synthHandoutInput(200, 140);
    const before = Array.from(input.rgba.subarray(0, 4000));
    makeHandout(input, opts({ mistakes: 1 }));
    expect(Array.from(input.rgba.subarray(0, 4000))).toEqual(before);
  });

  it('is bit-for-bit stable: pinned golden hash (a change to the output must fail here)', () => {
    const input = synthHandoutInput(256, 160);
    const r = makeHandout(input, opts({ seed: 42, age: 0.8, mistakes: 0.6 }));
    expect(handoutHash(r)).toBe(GOLDEN);
  });
});

/** Golden output hash. If a deliberate change to the look moves it, update it AND say so. */
const GOLDEN = 'ce62b93c';
