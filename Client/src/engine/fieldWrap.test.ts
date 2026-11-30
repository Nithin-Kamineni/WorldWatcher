import { describe, expect, it } from 'vitest';
import { FIELD_RANGE_WORLD, decodeFieldByte, encodeSignedField } from './distanceField';
import { createJfaState, jfaField, jfaRegions, jfaRun, wrapDx, type JfaGrid } from './jfa';

/** Plan/10 GLB7: on a globe map (equirect, wraps left-right) the coast distance field must wrap
 * too, so coast glow / rings / hatching meet at the seam. Both the exact CPU EDT (the fallback)
 * and the jump flood (the GPU's reference) take `wrapX` = the period in texels. */

const WPT = 4;

function grid(w: number, h: number, f: (x: number, y: number) => number): JfaGrid {
  const cover = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) cover[y * w + x] = Math.max(0, Math.min(255, Math.round(f(x + 0.5, y + 0.5) * 255)));
  return { cover, width: w, height: h };
}

/** A soft disc of land centred at (cx, cy) drawn periodically in x with period `p`. */
const wrappedDisc = (cx: number, cy: number, r: number, p: number) => (x: number, y: number) => {
  let d = Infinity;
  for (const k of [-1, 0, 1]) d = Math.min(d, Math.hypot(x - cx - k * p, y - cy));
  return Math.max(0, Math.min(1, r - d + 0.5));
};

describe('wrapDx', () => {
  it('takes the shorter way round, unchanged when flat', () => {
    expect(wrapDx(90, 100)).toBe(-10);
    expect(wrapDx(-90, 100)).toBe(10);
    expect(wrapDx(30, 100)).toBe(30);
    expect(wrapDx(90, 0)).toBe(90);
  });
});

describe('jump flood with wrap', () => {
  const w = 128;
  const h = 64;
  // Land hugging the left edge (cut off by it, as on a flat map): on a globe its coast is close to
  // the right edge too, across the seam.
  const g = grid(w, h, wrappedDisc(4, 32, 12, 1e9));
  /** The flat grid three times side by side - what the wrapped field must equal in the middle. */
  const tiled = (src: JfaGrid): JfaGrid => {
    const out = new Uint8Array(3 * src.width * src.height);
    for (let y = 0; y < src.height; y++) for (let k = 0; k < 3; k++) out.set(src.cover.subarray(y * src.width, (y + 1) * src.width), y * 3 * src.width + k * src.width);
    return { cover: out, width: 3 * src.width, height: src.height };
  };

  it('the field is periodic: land at x = 0 gives sea distances at x = W - 1 like its mirror', () => {
    const { field } = jfaField(g, WPT, w);
    const ref = jfaField(tiled(g), WPT).field; // three copies, flat
    let max = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) max = Math.max(max, Math.abs(field[y * w + x] - ref[y * 3 * w + w + x]));
    expect(max).toBeLessThanOrEqual(0.5 * WPT);
    // The last column is right next to land across the seam, not "far out at sea".
    expect(field[32 * w + w - 1]).toBeLessThan(2 * WPT);
    expect(field[32 * w + w - 12]).toBeLessThan(FIELD_RANGE_WORLD);
  });

  it('flat (wrapX 0) is unchanged: the last column is open sea', () => {
    const flat = jfaField(g, WPT).field;
    expect(jfaField(g, WPT, 0).field).toEqual(flat);
    expect(flat[32 * w + w - 1]).toBeGreaterThan(50);
  });

  it('first and last columns agree across the seam (a periodic picture)', () => {
    const { field } = jfaField(grid(w, h, wrappedDisc(64, 32, 20, w)), WPT, w);
    const sea = jfaField(grid(w, h, wrappedDisc(0, 32, 20, w)), WPT, w).field; // land on the seam
    for (let y = 0; y < h; y++) {
      expect(Math.abs(field[y * w] - field[y * w + w - 1]), `row ${y}`).toBeLessThanOrEqual(WPT + 0.5);
      expect(Math.abs(sea[y * w] - sea[y * w + w - 1]), `row ${y}`).toBeLessThanOrEqual(WPT + 0.5);
    }
  });

  it('an incremental run touching an edge widens to the whole width, and equals a full run', () => {
    const r = jfaRegions({ x0: 0, y0: 10, x1: 8, y1: 20 }, w, h, WPT, w);
    expect(r.process.x0).toBe(0);
    expect(r.process.x1).toBe(w);
    const gg = grid(w, h, wrappedDisc(64, 32, 10, w));
    const state = createJfaState(w, h);
    jfaRun(state, gg, WPT, null, w);
    // Paint land at the right edge, rerun only around it.
    for (let y = 20; y < 40; y++) for (let x = w - 6; x < w; x++) gg.cover[y * w + x] = 255;
    jfaRun(state, gg, WPT, { x0: w - 6, y0: 20, x1: w, y1: 40 }, w);
    const full = jfaField(gg, WPT, w).field;
    let max = 0;
    for (let i = 0; i < full.length; i++) max = Math.max(max, Math.abs(full[i] - state.field[i]));
    expect(max).toBeLessThanOrEqual(0.5 * WPT);
    // ...and the paint at the right edge reaches the left edge's field.
    expect(state.field[30 * w + 2]).toBeLessThan(FIELD_RANGE_WORLD / 2);
  });
});

describe('CPU EDT with wrap', () => {
  const w = 96;
  const h = 48;
  const land = new Uint8Array(w * h);
  for (let y = 16; y < 32; y++) for (let x = 0; x < 6; x++) land[y * w + x] = 1; // land against the left edge

  it('matches the flat EDT of three copies, centre copy', () => {
    const wrapped = encodeSignedField(land, w, h, WPT, undefined, w);
    const wide = new Uint8Array(3 * w * h);
    for (let y = 0; y < h; y++) for (let k = 0; k < 3; k++) wide.set(land.subarray(y * w, y * w + w), y * 3 * w + k * w);
    const ref = encodeSignedField(wide, 3 * w, h, WPT);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) expect(wrapped[y * w + x]).toBe(ref[y * 3 * w + w + x]);
  });

  it('flat output is byte-identical to before (no wrap argument)', () => {
    expect(encodeSignedField(land, w, h, WPT, undefined, 0)).toEqual(encodeSignedField(land, w, h, WPT));
  });

  it('the last column sees the land across the seam', () => {
    const flat = encodeSignedField(land, w, h, WPT);
    const wrapped = encodeSignedField(land, w, h, WPT, undefined, w);
    expect(decodeFieldByte(flat[24 * w + w - 1])).toBeGreaterThan(300 - 64); // clamped far sea
    expect(decodeFieldByte(wrapped[24 * w + w - 1])).toBeLessThan(4);
  });
});
