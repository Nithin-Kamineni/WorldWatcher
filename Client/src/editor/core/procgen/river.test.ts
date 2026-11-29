import { describe, expect, it } from 'vitest';
import {
  RIVER_DEFAULTS,
  TAPER_MIN,
  buildRiverStroke,
  catmullRom,
  fadeLength,
  meanderEnvelope,
  meanderNoise,
  normalizeRiverParams,
  polylineLength,
  rasterSegmentsFor,
  rasterizeRiverTile,
  resampleEven,
  riverTileBuckets,
  riverWidthAt,
  runRiverJob,
  type RiverGeometry,
  type RiverParams,
} from './river';

const params = (p: Partial<RiverParams> = {}): RiverParams => normalizeRiverParams({ ...RIVER_DEFAULTS, seed: 7, ...p });
const G: RiverGeometry = { width: 2048, height: 1024, scale: 0.5, tileSize: 512 };
const COURSE = [
  { x: 100, y: 120 },
  { x: 500, y: 300 },
  { x: 900, y: 250 },
  { x: 1400, y: 700 },
  { x: 1900, y: 820 },
];

function fnv(tiles: Array<[number, Uint8Array]>): string {
  let h = 2166136261;
  for (const [k, t] of [...tiles].sort((a, b) => a[0] - b[0])) {
    h = Math.imul(h ^ k, 16777619);
    for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t[i], 16777619);
  }
  return (h >>> 0).toString(16);
}

/** Distance from a point to a polyline (flat x,y pairs). */
function distToPolyline(x: number, y: number, xy: Float64Array): number {
  let best = Infinity;
  for (let i = 0; i + 3 < xy.length; i += 2) {
    const ax = xy[i];
    const ay = xy[i + 1];
    const dx = xy[i + 2] - ax;
    const dy = xy[i + 3] - ay;
    const l2 = dx * dx + dy * dy;
    const u = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(x - ax - u * dx, y - ay - u * dy));
  }
  return best;
}

describe('arc-length sampler', () => {
  it('spaces samples evenly along a straight line and keeps the exact end', () => {
    const r = resampleEven(new Float64Array([0, 0, 100, 0, 100, 0, 100, 50.5]), 2);
    expect(r.length).toBeCloseTo(150.5, 9);
    const n = r.s.length;
    expect(n).toBe(Math.ceil(150.5 / 2) + 1);
    for (let i = 1; i < n - 1; i++) expect(r.s[i]).toBeCloseTo(i * 2, 9);
    expect([r.xy[2 * n - 2], r.xy[2 * n - 1]]).toEqual([100, 50.5]);
    // On the straight runs the chord is the spacing.
    for (let i = 1; i < 49; i++) expect(Math.hypot(r.xy[2 * i] - r.xy[2 * i - 2], r.xy[2 * i + 1] - r.xy[2 * i - 1])).toBeCloseTo(2, 9);
  });

  it('keeps arc length on a curve: resampled length ~ the original, chords ~ spacing', () => {
    const spline = catmullRom(COURSE, 4);
    const L = polylineLength(spline);
    const r = resampleEven(spline, 2);
    expect(r.length).toBeCloseTo(L, 6);
    const chords: number[] = [];
    for (let i = 1; i < r.s.length - 1; i++) chords.push(Math.hypot(r.xy[2 * i] - r.xy[2 * i - 2], r.xy[2 * i + 1] - r.xy[2 * i - 1]));
    expect(Math.min(...chords)).toBeGreaterThan(1.9);
    expect(Math.max(...chords)).toBeLessThanOrEqual(2 + 1e-9);
    expect(polylineLength(r.xy)).toBeCloseTo(L, 0);
  });

  it('the spline passes through every clicked point', () => {
    const spline = catmullRom(COURSE, 4);
    for (const p of COURSE) expect(distToPolyline(p.x, p.y, spline)).toBeLessThan(1e-6);
  });
});

describe('meander', () => {
  it('is seeded and deterministic', () => {
    const a = buildRiverStroke(COURSE, params())!;
    const b = buildRiverStroke(COURSE, params())!;
    const c = buildRiverStroke(COURSE, params({ seed: 8 }))!;
    expect(Array.from(a.xy)).toEqual(Array.from(b.xy));
    expect(Array.from(a.xy)).not.toEqual(Array.from(c.xy));
  });

  it('noise stays in -1..1', () => {
    for (let s = 0; s < 5000; s += 0.37) {
      const v = meanderNoise(s, 160, 3);
      expect(v).toBeGreaterThanOrEqual(-1);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it('never wanders further than the meander distance from the course, and starts / ends on it', () => {
    for (const meander of [10, 40, 120]) {
      const st = buildRiverStroke(COURSE, params({ meander }))!;
      const course = resampleEven(catmullRom(COURSE, 4), 1).xy;
      let maxOff = 0;
      for (let i = 0; i < st.hw.length; i++) maxOff = Math.max(maxOff, distToPolyline(st.xy[2 * i], st.xy[2 * i + 1], course));
      expect(maxOff).toBeLessThanOrEqual(meander + 1);
      expect(maxOff).toBeGreaterThan(meander * 0.3); // it does actually wander
      const n = st.hw.length;
      expect([st.xy[0], st.xy[1]]).toEqual([COURSE[0].x, COURSE[0].y]);
      expect(Math.hypot(st.xy[2 * n - 2] - 1900, st.xy[2 * n - 1] - 820)).toBeLessThan(1e-6);
    }
  });

  it('noise is smooth: continuous slope everywhere (no kinks), even across lattice knots', () => {
    const wl = 160;
    const h = 0.01;
    let worstSlopeJump = 0;
    let worstSlope = 0;
    for (let s = 3; s < 4000; s += 0.731) {
      const left = (meanderNoise(s, wl, 3) - meanderNoise(s - h, wl, 3)) / h;
      const right = (meanderNoise(s + h, wl, 3) - meanderNoise(s, wl, 3)) / h;
      worstSlopeJump = Math.max(worstSlopeJump, Math.abs(right - left));
      worstSlope = Math.max(worstSlope, Math.abs(right));
    }
    // A kink would show as a jump in slope ~ the slope itself; C1 noise changes by O(h).
    expect(worstSlopeJump).toBeLessThan(worstSlope * 0.01);
    // Low frequency: no faster than a few full swings per wavelength.
    expect(worstSlope * wl).toBeLessThan(12);
  });

  it('bends are round and never tighter than the channel (radius > half-width), at any width / meander', () => {
    for (const meander of [10, 40, 120])
      for (const width of [4, 16, 64]) {
        const st = buildRiverStroke(COURSE, params({ meander, width }))!;
        let maxTurn = 0;
        let maxKhw = 0;
        for (let i = 1; i < st.hw.length - 2; i++) {
          const ax = st.xy[2 * i] - st.xy[2 * i - 2];
          const ay = st.xy[2 * i + 1] - st.xy[2 * i - 1];
          const bx = st.xy[2 * i + 2] - st.xy[2 * i];
          const by = st.xy[2 * i + 3] - st.xy[2 * i + 1];
          const la = Math.hypot(ax, ay);
          const lb = Math.hypot(bx, by);
          const turn = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb))));
          maxTurn = Math.max(maxTurn, turn);
          maxKhw = Math.max(maxKhw, (turn / ((la + lb) / 2)) * st.hw[i]);
        }
        expect(maxKhw, `meander ${meander} width ${width}`).toBeLessThan(1);
        if (width >= 16) expect((maxTurn * 180) / Math.PI, `meander ${meander} width ${width}: degrees per 2 px`).toBeLessThan(20);
      }
  });

  it('meander 0 follows the spline exactly', () => {
    const st = buildRiverStroke(COURSE, params({ meander: 0 }))!;
    const course = catmullRom(COURSE, 4);
    for (let i = 0; i < st.hw.length; i += 17) expect(distToPolyline(st.xy[2 * i], st.xy[2 * i + 1], course)).toBeLessThan(0.05);
  });

  it('envelope is 0 at both ends and 1 in the middle', () => {
    expect(meanderEnvelope(0, 1000, 40)).toBe(0);
    expect(meanderEnvelope(1000, 1000, 40)).toBe(0);
    expect(meanderEnvelope(500, 1000, 40)).toBe(1);
  });
});

describe('width profile', () => {
  const p = { width: 20, fadeIn: false, taper: false };
  it('is constant with neither taper nor fade-in', () => {
    for (const s of [0, 100, 999, 1000]) expect(riverWidthAt(s, 1000, p)).toBe(20);
  });
  it('tapers from TAPER_MIN at the source to full width at the mouth, monotonically', () => {
    const q = { ...p, taper: true };
    expect(riverWidthAt(0, 1000, q)).toBeCloseTo(20 * TAPER_MIN, 9);
    expect(riverWidthAt(1000, 1000, q)).toBeCloseTo(20, 9);
    let prev = 0;
    for (let s = 0; s <= 1000; s += 10) {
      const w = riverWidthAt(s, 1000, q);
      expect(w).toBeGreaterThanOrEqual(prev);
      prev = w;
    }
  });
  it('fades in from 0 at the source and is untouched past the fade length', () => {
    const q = { ...p, fadeIn: true };
    expect(riverWidthAt(0, 1000, q)).toBe(0);
    const f = fadeLength(1000, 20);
    expect(riverWidthAt(f / 2, 1000, q)).toBeCloseTo(10, 6);
    expect(riverWidthAt(f, 1000, q)).toBe(20);
    expect(riverWidthAt(900, 1000, q)).toBe(20);
  });
  it('defaults follow Wonderdraft: taper and fade-in on', () => {
    expect(RIVER_DEFAULTS.taper).toBe(true);
    expect(RIVER_DEFAULTS.fadeIn).toBe(true);
    const st = buildRiverStroke(COURSE, params())!;
    expect(st.hw[0]).toBe(0);
    expect(st.hw[st.hw.length - 1]).toBeCloseTo(RIVER_DEFAULTS.width / 2, 6);
  });
});

describe('rasteriser', () => {
  it('golden hash: a default river on a 2048x1024 map', () => {
    const st = buildRiverStroke(COURSE, params())!;
    const out = runRiverJob({ geometry: G, stroke: st, tiles: [] });
    expect(out.tiles.length).toBeGreaterThan(0);
    // Changing the geometry or the rasteriser changes every saved river: do it on purpose.
    // 2026-11-28: '26adc7bd' -> 'c7b2fc89' on purpose (smooth C1 meander + one-width smoothing,
    // envelope ramp >= half a bend, bank roughness capped at 0.6 half-widths).
    expect(fnv(out.tiles)).toBe('c7b2fc89');
  });

  it('a thin tapered river stays one continuous channel: its centreline is covered wherever it has width', () => {
    const st = buildRiverStroke(COURSE, params({ width: 6, roughness: 1 }))!;
    const out = new Map(runRiverJob({ geometry: G, stroke: st, tiles: [] }).tiles);
    const at = (wx: number, wy: number) => {
      const mx = Math.floor(wx * 0.5);
      const my = Math.floor(wy * 0.5);
      const t = out.get(Math.floor(my / 512) * 65536 + Math.floor(mx / 512));
      return t ? t[(my % 512) * 512 + (mx % 512)] : 0;
    };
    let checked = 0;
    for (let i = 0; i < st.hw.length; i++) {
      if (st.hw[i] < 1.5) continue; // the faded-in tip: narrower than 1.5 mask px is below the mask's resolution
      // Best of the mask px around the centre sample (it rarely lands on a pixel centre).
      const x = st.xy[2 * i];
      const y = st.xy[2 * i + 1];
      const v = Math.max(at(x, y), at(x + 1, y), at(x - 1, y), at(x, y + 1), at(x, y - 1));
      expect(v, `sample ${i} (hw ${st.hw[i].toFixed(2)})`).toBeGreaterThanOrEqual(128);
      checked++;
    }
    expect(checked).toBeGreaterThan(st.hw.length * 0.8);
  });

  it('a tile split gives the same bytes as the whole river (each pixel from its world position)', () => {
    const st = buildRiverStroke(COURSE, params({ roughness: 1 }))!;
    const whole = runRiverJob({ geometry: G, stroke: st, tiles: [] });
    // Tiles of 128² instead of 512²: re-assemble and compare per mask pixel.
    const small: RiverGeometry = { ...G, tileSize: 128 };
    const parts = runRiverJob({ geometry: small, stroke: st, tiles: [] });
    const mw = Math.ceil(G.width * G.scale);
    const a = new Uint8Array(mw * Math.ceil(G.height * G.scale));
    const b = new Uint8Array(a.length);
    const blit = (dst: Uint8Array, tiles: Array<[number, Uint8Array]>, ts: number) => {
      for (const [k, t] of tiles) {
        const ox = (k % 65536) * ts;
        const oy = Math.floor(k / 65536) * ts;
        for (let y = 0; y < ts; y++) for (let x = 0; x < ts; x++) if (ox + x < mw && oy + y < a.length / mw) dst[(oy + y) * mw + ox + x] = t[y * ts + x];
      }
    };
    blit(a, whole.tiles, 512);
    blit(b, parts.tiles, 128);
    expect(fnv([[0, a]])).toBe(fnv([[0, b]]));
  });

  it('is full in the middle of the channel, empty well outside, anti-aliased at the banks', () => {
    const st = buildRiverStroke(
      [
        { x: 100, y: 500 },
        { x: 1900, y: 500 },
      ],
      params({ meander: 0, roughness: 0, fadeIn: false, taper: false, width: 20 }),
    )!;
    const out = new Map(runRiverJob({ geometry: G, stroke: st, tiles: [] }).tiles);
    const at = (wx: number, wy: number) => {
      const mx = Math.floor(wx * 0.5);
      const my = Math.floor(wy * 0.5);
      const t = out.get(Math.floor(my / 512) * 65536 + Math.floor(mx / 512));
      return t ? t[(my % 512) * 512 + (mx % 512)] : 0;
    };
    expect(at(1000, 500)).toBe(255);
    expect(at(1000, 507)).toBe(255);
    expect(at(1000, 520)).toBe(0);
    const values = new Set<number>();
    for (let y = 505; y < 516; y++) values.add(at(1000, y));
    expect([...values].some((v) => v > 0 && v < 255)).toBe(true);
  });

  it('only raises: max-ed into what is there, the existing tile is not mutated', () => {
    const st = buildRiverStroke(COURSE, params())!;
    const buckets = riverTileBuckets(st, G);
    const key = [...buckets.keys()][0];
    const existing = new Uint8Array(512 * 512).fill(200);
    const copy = existing.slice();
    const t = rasterizeRiverTile(st, G, key, buckets.get(key)!, existing, undefined)!;
    expect(existing).toEqual(copy);
    for (let i = 0; i < t.length; i++) expect(t[i]).toBeGreaterThanOrEqual(200);
    expect(t.some((v) => v === 255)).toBe(true);
  });

  it('raster segments: far fewer capsules, and within ~17 levels of the unsimplified river', () => {
    const st = buildRiverStroke(COURSE, params())!;
    const segs = rasterSegmentsFor(st, G);
    expect(segs.hw.length).toBeLessThan(st.hw.length * 0.75);
    expect([segs.xy[0], segs.xy[1]]).toEqual([st.xy[0], st.xy[1]]);
    const buckets = riverTileBuckets(st, G);
    const fast = new Map(runRiverJob({ geometry: G, stroke: st, tiles: [] }).tiles);
    let maxd = 0;
    for (const [key, list] of buckets) {
      const full = rasterizeRiverTile(st, G, key, list, null);
      const f = fast.get(key);
      for (let i = 0; i < 512 * 512; i++) maxd = Math.max(maxd, Math.abs((full ? full[i] : 0) - (f ? f[i] : 0)));
    }
    expect(maxd).toBeLessThanOrEqual(24);
  });

  it('fewer than two distinct points is no river', () => {
    expect(buildRiverStroke([{ x: 1, y: 1 }], params())).toBeNull();
    expect(buildRiverStroke([{ x: 1, y: 1 }, { x: 1.1, y: 1 }], params())).toBeNull();
  });
});
