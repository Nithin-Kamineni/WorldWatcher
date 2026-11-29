import { describe, expect, it } from 'vitest';
import { FIELD_RANGE_WORLD, squaredDistanceTransform } from './distanceField';
import {
  NO_SEED,
  coverageFromTiles,
  createJfaState,
  fixedPointScale,
  fromHalf,
  jfaField,
  jfaRegions,
  jfaRun,
  jfaSeed,
  jfaSteps,
  packSeed,
  rectArea,
  toHalf,
  unpackSeedX,
  unpackSeedY,
  type JfaGrid,
} from './jfa';
import { SparseMaskTiles } from './maskTiles';

/** "JFA vs CPU reference" at the algorithm level (Plan/04 §3.5). Two questions:
 *  1. Does the jump flood find the nearest seed? Compared with brute force over the same seeds.
 *  2. Does the resulting field agree with the exact CPU EDT field the worker draws today? */

const WPT = 4; // world px per texel (1:4)
const RANGE_TEXELS = FIELD_RANGE_WORLD / WPT;

function rng(seed: number) {
  let s = seed;
  return () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
}

function grid(w: number, h: number, f: (x: number, y: number) => number): JfaGrid {
  const cover = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) cover[y * w + x] = Math.max(0, Math.min(255, Math.round(f(x + 0.5, y + 0.5) * 255)));
  return { cover, width: w, height: h };
}

/** Random overlapping discs; `soft` gives anti-aliased coverage like a real brush mask. */
function blobs(w: number, h: number, n: number, seed: number, soft: boolean): JfaGrid {
  const r = rng(seed);
  const discs = Array.from({ length: n }, () => ({ x: r() * w, y: r() * h, r: 2 + r() * w * 0.15 }));
  return grid(w, h, (x, y) => {
    let best = -Infinity;
    for (const d of discs) best = Math.max(best, d.r - Math.hypot(x - d.x, y - d.y));
    return soft ? Math.max(0, Math.min(1, best + 0.5)) : best >= 0 ? 1 : 0;
  });
}

/** Exact nearest-seed distance (texels) by brute force over the seed set. */
function bruteSeedDistance(seeds: Uint32Array, w: number, h: number, scale: number): Float64Array {
  const pts: number[] = [];
  for (const s of seeds) if (s !== NO_SEED) pts.push(unpackSeedX(s, scale), unpackSeedY(s, scale));
  const out = new Float64Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let best = Infinity;
      for (let i = 0; i < pts.length; i += 2) best = Math.min(best, (pts[i] - x - 0.5) ** 2 + (pts[i + 1] - y - 0.5) ** 2);
      out[y * w + x] = Math.sqrt(best);
    }
  }
  return out;
}

/** The worker's exact field, unquantised, in world px (+ = sea). */
function exactEdtField(g: JfaGrid): Float64Array {
  const { cover, width: w, height: h } = g;
  const land = (i: number) => cover[i] >= 128;
  const toLand = squaredDistanceTransform(w, h, land);
  const toWater = squaredDistanceTransform(w, h, (i) => !land(i));
  const out = new Float64Array(w * h);
  for (let i = 0; i < out.length; i++) {
    const sd = land(i) ? -(Math.sqrt(toWater[i]) - 0.5) : Math.sqrt(toLand[i]) - 0.5;
    out[i] = Math.max(-FIELD_RANGE_WORLD, Math.min(FIELD_RANGE_WORLD, sd * WPT));
  }
  return out;
}

function stats(a: ArrayLike<number>, b: ArrayLike<number>, only?: (i: number) => boolean) {
  let max = 0;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < a.length; i++) {
    if (only && !only(i)) continue;
    const e = Math.abs(a[i] - b[i]);
    max = Math.max(max, e);
    sum += e;
    n++;
  }
  return { max, mean: n ? sum / n : 0, n };
}

/** JFA's nearest seed vs the true nearest seed, in texels, over texels within the field range. */
function jfaError(g: JfaGrid) {
  const { seeds, scale } = jfaField(g, WPT);
  const initial = jfaSeed(g, scale);
  const exact = bruteSeedDistance(initial, g.width, g.height, scale);
  const got = new Float64Array(seeds.length);
  for (let i = 0; i < seeds.length; i++) {
    const s = seeds[i];
    const x = i % g.width;
    const y = Math.floor(i / g.width);
    got[i] = s === NO_SEED ? Infinity : Math.hypot(unpackSeedX(s, scale) - x - 0.5, unpackSeedY(s, scale) - y - 0.5);
  }
  return stats(got, exact, (i) => exact[i] < RANGE_TEXELS - 1);
}

/** The final field vs the worker's EDT field, in texels. */
function fieldError(g: JfaGrid) {
  const { field } = jfaField(g, WPT);
  const exact = exactEdtField(g);
  const s = stats(field, exact, (i) => Math.abs(exact[i]) < FIELD_RANGE_WORLD - 2 * WPT);
  return { max: s.max / WPT, mean: s.mean / WPT, n: s.n };
}

describe('jfa schedule and packing', () => {
  it('bounds the flood by the field range: K..1 then +1', () => {
    expect(jfaSteps(64)).toEqual([64, 32, 16, 8, 4, 2, 1, 1]);
    expect(jfaSteps(128)).toEqual([128, 64, 32, 16, 8, 4, 2, 1, 1]);
    expect(jfaSteps(50)).toEqual([64, 32, 16, 8, 4, 2, 1, 1]);
  });

  it('packs seeds losslessly at the grid fixed-point scale and never collides with NO_SEED', () => {
    expect(fixedPointScale(2048, 2048)).toBe(16);
    expect(fixedPointScale(4096, 2048)).toBe(8);
    const s = fixedPointScale(2048, 1024);
    const p = packSeed(1234.5625, 777.25, s, 2048, 1024);
    expect(unpackSeedX(p, s)).toBe(1234.5625);
    expect(unpackSeedY(p, s)).toBe(777.25);
    expect(packSeed(1e9, 1e9, s, 2048, 1024)).not.toBe(NO_SEED);
  });

  it('half floats round-trip what the field stores', () => {
    for (const v of [0, 1, -1, 0.5, 22, -256, 256, 123.456]) expect(fromHalf(toHalf(v))).toBeCloseTo(v, 1);
    expect(toHalf(256)).toBe(0x5c00);
  });
});

describe('jfa vs exact nearest seed (same seeds)', () => {
  const cases: Array<[string, JfaGrid]> = [
    ['random hard blobs', blobs(96, 80, 9, 7, false)],
    ['random soft blobs', blobs(96, 96, 14, 99, true)],
    ['thin lines', grid(96, 96, (x, y) => (Math.abs(y - 0.3 * x - 20) < 0.5 || Math.abs(x - 70) < 0.5 ? 1 : 0))],
    ['single point', grid(64, 64, (x, y) => (Math.floor(x) === 30 && Math.floor(y) === 31 ? 1 : 0))],
  ];
  for (const [name, g] of cases) {
    it(name, () => {
      const e = jfaError(g);
      expect(e.n).toBeGreaterThan(0);
      // JFA+1 is near-exact; any miss is a rare, tiny one.
      expect(e.max, `${name} max`).toBeLessThan(0.75);
      expect(e.mean, `${name} mean`).toBeLessThan(0.01);
    });
  }
});

describe('jfa field vs the CPU EDT field', () => {
  it('empty and full masks are all sea / all land at the range', () => {
    const sea = jfaField(grid(32, 32, () => 0), WPT).field;
    const land = jfaField(grid(32, 32, () => 1), WPT).field;
    expect(sea.every((v) => v === FIELD_RANGE_WORLD)).toBe(true);
    expect(land.every((v) => v === -FIELD_RANGE_WORLD)).toBe(true);
  });

  const cases: Array<[string, JfaGrid, number, number]> = [
    // [name, grid, max texels, mean texels]: the EDT measures to binary texel centres - 0.5, the
    // JFA to the sub-texel 0.5 crossing, so they differ by a fraction of a texel on curves.
    ['random hard blobs', blobs(128, 96, 10, 3, false), 1.0, 0.25],
    ['random soft blobs', blobs(128, 128, 12, 42, true), 1.0, 0.3],
    ['thin lines', grid(96, 96, (x, y) => (Math.abs(y - 0.3 * x - 20) < 0.5 || Math.abs(x - 70) < 0.5 ? 1 : 0)), 1.0, 0.3],
    ['single point', grid(64, 64, (x, y) => (Math.floor(x) === 30 && Math.floor(y) === 31 ? 1 : 0)), 1.0, 0.6],
  ];
  for (const [name, g, maxT, meanT] of cases) {
    it(name, () => {
      const e = fieldError(g);
      expect(e.max, `${name} max texels`).toBeLessThanOrEqual(maxT);
      expect(e.mean, `${name} mean texels`).toBeLessThanOrEqual(meanT);
    });
  }

  it('a soft-edged disc gives distances to the true circle within a fifth of a texel (no staircase)', () => {
    const cx = 64.3;
    const cy = 61.7;
    const r = 30.4;
    const g = grid(128, 128, (x, y) => Math.max(0, Math.min(1, r - Math.hypot(x - cx, y - cy) + 0.5)));
    const { field } = jfaField(g, WPT);
    let max = 0;
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        const truth = (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - r) * WPT;
        if (Math.abs(truth) > 40 * WPT) continue;
        max = Math.max(max, Math.abs(field[y * 128 + x] - truth) / WPT);
      }
    }
    expect(max).toBeLessThan(0.2);
  });
});

describe('incremental runs (what a brush stroke does)', () => {
  it('limits the work to the changed rect plus reach / range', () => {
    const r = jfaRegions({ x0: 1000, y0: 1000, x1: 1256, y1: 1256 }, 2048, 2048, WPT);
    expect(r.seeds).toEqual({ x0: 999, y0: 999, x1: 1257, y1: 1257 });
    expect(r.process).toEqual({ x0: 999 - 128, y0: 999 - 128, x1: 1257 + 128, y1: 1257 + 128 });
    expect(r.output.x0 % 2).toBe(0);
    expect(r.output.x1 % 2).toBe(0);
    expect(r.output.y0).toBe(999 - 65);
    expect(rectArea(r.process) / (2048 * 2048)).toBeLessThan(0.07);
  });

  it('a sequence of local edits gives the same field as recomputing from scratch', () => {
    const w = 160;
    const h = 128;
    const wpt = 8; // range = 32 texels, so edits far apart have independent regions
    const g = blobs(w, h, 6, 5, true);
    const state = createJfaState(w, h);
    jfaRun(state, g, wpt, null);
    const r = rng(77);
    for (let edit = 0; edit < 25; edit++) {
      // Paint or erase a soft disc, like a dab, and rerun only around it.
      const cx = r() * w;
      const cy = r() * h;
      const rad = 2 + r() * 12;
      const add = r() < 0.6;
      const changed = { x0: Math.max(0, Math.floor(cx - rad - 1)), y0: Math.max(0, Math.floor(cy - rad - 1)), x1: Math.min(w, Math.ceil(cx + rad + 1)), y1: Math.min(h, Math.ceil(cy + rad + 1)) };
      for (let y = changed.y0; y < changed.y1; y++) {
        for (let x = changed.x0; x < changed.x1; x++) {
          const a = Math.max(0, Math.min(1, rad - Math.hypot(x + 0.5 - cx, y + 0.5 - cy) + 0.5)) * 255;
          const i = y * w + x;
          g.cover[i] = add ? Math.max(g.cover[i], Math.round(a)) : Math.min(g.cover[i], Math.round(255 - a));
        }
      }
      jfaRun(state, g, wpt, changed);
      const full = jfaField(g, wpt).field;
      const e = stats(state.field, full);
      expect(e.max, `edit ${edit} max world px`).toBeLessThanOrEqual(0.5 * wpt);
      expect(e.mean, `edit ${edit} mean world px`).toBeLessThan(0.01);
    }
  });
});

describe('coverageFromTiles', () => {
  it('averages 2x2 mask blocks and rewrites only the given tiles', () => {
    const tiles = new SparseMaskTiles({ worldSize: 2048, scale: 0.5, tileSize: 512 });
    tiles.stampDab({ x: 512, y: 512, radius: 200, hardness: 1, mode: 'add', strength: 1 });
    const g: JfaGrid = { cover: new Uint8Array(512 * 512), width: 512, height: 512 };
    const rect = coverageFromTiles(tiles, g, 512, 2);
    expect(rect).toEqual({ x0: 0, y0: 0, x1: 256, y1: 256 }); // one 512² mask tile = 256² texels
    expect(g.cover[128 * 512 + 128]).toBe(255); // world (512, 512)
    expect(g.cover[10 * 512 + 10]).toBe(0);
    g.cover.fill(7);
    coverageFromTiles(tiles, g, 512, 2, [tiles.keys().next().value!]);
    expect(g.cover[128 * 512 + 128]).toBe(255);
  });
});
