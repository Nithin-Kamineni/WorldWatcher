/** River geometry and rasteriser (Plan/03 §4 "River tool", Wonderdraft's river: click points;
 * width, roughness, meander distance, source fade-in, width tapering). Pure and seeded: the same
 * points + params give the same bytes on any machine, bit for bit.
 *
 * PIPELINE.
 *   1. A centripetal Catmull-Rom spline through the clicked points (no cusps or loops between
 *      close points), sampled densely.
 *   2. `resampleEven` - an arc-length sampler: evenly spaced samples along the polyline.
 *   3. Meander: each sample is pushed along the path's normal by
 *        meander * envelope(s) * fBm1D(s)
 *      where s is arc length, the noise (`meanderNoise`) is seeded integer-hash value noise with
 *      C1 Catmull-Rom interpolation, bounded to -1..1 by construction (no clamp), with its bend
 *      wavelength scaled by the river width and the meander distance - round, flowing bends, not
 *      kinks - and the envelope ramps from 0 at the source and the mouth (so the river starts and
 *      ends where it was clicked). |offset| <= meander, always - that is what "meander distance"
 *      means here. Small-scale bank raggedness is separate (step 5's roughness, and the
 *      freshwater shader's edge noise).
 *   4. Resample the wandering line evenly again; give every sample a half-width from the width
 *      profile (taper: narrow at the source, full at the mouth; fade-in: from 0 at the source).
 *   5. Rasterise: each mask pixel's value is a function of its whole-map position only - the
 *      signed distance to the nearest capsule (min over segments, an order-independent min),
 *      pushed in/out by world-space roughness noise, through a ~1.5 mask px anti-aliased ramp.
 *      So any split (tiles, worker vs main thread) gives identical bytes.
 *
 * DETERMINISM. Only + - * /, Math.sqrt (IEEE correctly rounded), floor/abs/min/max/round and
 * Math.imul. No Math.random, no sin/cos/pow.
 *
 * GLOBE MAPS (Plan/10 GLB7, checklist GLB-S1). On an equirect map (`RiverGeometry.wrapX`) x wraps
 * at the canvas width W. The clicked course is UNWRAPPED first (`unwrapRiverPoints`: each point
 * takes the shorter way round from the one before, so a course from x = 0.95 W to x = 0.05 W
 * crosses the seam instead of running back across the whole map), the stroke is built from it as
 * usual (arc-length maths don't care where the seam is), and the raster pass runs once per copy
 * of the stroke shifted by a whole number of periods (k W) that reaches the map. Each copy samples
 * its bank noise at the UNWRAPPED position (pixel x - k W), so the banks continue across the seam
 * instead of switching noise there; the copies are max-ed together like any river. With no wrap
 * (and on flat maps) only the k = 0 copy runs - the same bytes as before (goldens unchanged). */

export interface RiverPoint {
  x: number;
  y: number;
}

export interface RiverParams {
  /** Full width at the mouth, world px. */
  width: number;
  /** 0..1: ragged banks (edge noise). */
  roughness: number;
  /** World px: the most the centreline wanders off the clicked course. */
  meander: number;
  /** Width ramps up from 0 at the source. */
  fadeIn: boolean;
  /** Narrow at the source, full width at the mouth. */
  taper: boolean;
  /** uint32. */
  seed: number;
}

/** Wonderdraft's river panel defaults are Width 4, Roughness 2 (of 0..4), Meander Distance 0.6,
 * Source Fade-In on (Plan/01 §6, screenshot 12), on its ~2K default map. Scaled to our 8K canvas:
 * width 4 -> 16 world px, roughness 2/4 -> 0.5, and WD's meander (its river in screenshot 14
 * wanders ~2.5 river widths) -> 40 world px. Tapering is on, as WD's rivers always taper. */
export const RIVER_DEFAULTS: Omit<RiverParams, 'seed'> = {
  width: 16,
  roughness: 0.5,
  meander: 40,
  fadeIn: true,
  taper: true,
};

export const RIVER_LIMITS = {
  width: { min: 1, max: 512 },
  roughness: { min: 0, max: 1 },
  meander: { min: 0, max: 1000 },
} as const;

/** At the source a tapered river is this fraction of its full width. */
export const TAPER_MIN = 0.25;

const sq = (v: number) => v * v;
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** Fill defaults and clamp. A missing seed becomes 1 (callers derive one with riverSeedFor). */
export function normalizeRiverParams(p: Partial<RiverParams>): RiverParams {
  return {
    width: clamp(num(p.width, RIVER_DEFAULTS.width), RIVER_LIMITS.width.min, RIVER_LIMITS.width.max),
    roughness: clamp(num(p.roughness, RIVER_DEFAULTS.roughness), 0, 1),
    meander: clamp(num(p.meander, RIVER_DEFAULTS.meander), 0, RIVER_LIMITS.meander.max),
    fadeIn: p.fadeIn ?? RIVER_DEFAULTS.fadeIn,
    taper: p.taper ?? RIVER_DEFAULTS.taper,
    seed: (Math.floor(num(p.seed, 1)) >>> 0),
  };
}

/** A stable per-river seed from its source point: each river wanders differently, and redrawing
 * the same river from the same place gives the same one. */
export function riverSeedFor(points: ReadonlyArray<RiverPoint>): number {
  if (!points.length) return 1;
  return hash3(Math.round(points[0].x), Math.round(points[0].y), 0x51ae) % 1_000_000_000;
}

// ------------------------------------------------------------------------------ noise

/** Integer lattice hash (murmur3 finaliser), as in landmass.ts. */
function hash3(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Lattice value at integer k: `alternate` gives bends that swing side to side (the sign flips
 * every knot, except that ~30% of knots break the pattern - a long swing on one side - with random
 * size 0.25..1), otherwise a plain random value in -1..1. */
function latticeValue(k: number, octave: number, seed: number, alternate: boolean): number {
  const h = hash3(k, octave, seed);
  if (!alternate) return (h / 4294967296) * 2 - 1;
  const a = 0.25 + 0.75 * ((h & 0xffffff) / 16777216);
  const flip = (h >>> 24) < 77 ? 1 : 0; // 77/256 ~ 30%
  return ((k & 1) ^ flip) ? -a : a;
}

/** 1D value noise with uniform Catmull-Rom interpolation between lattice values: C1 (no kinks,
 * the slope is continuous through every knot) and, for values in -1..1, bounded by 1.25 (the sum
 * of the basis weights' magnitudes). */
function crNoise1(x: number, octave: number, seed: number, alternate: boolean): number {
  const i = Math.floor(x);
  const f = x - i;
  const p0 = latticeValue(i - 1, octave, seed, alternate);
  const p1 = latticeValue(i, octave, seed, alternate);
  const p2 = latticeValue(i + 1, octave, seed, alternate);
  const p3 = latticeValue(i + 2, octave, seed, alternate);
  const f2 = f * f;
  return 0.5 * (2 * p1 + (p2 - p0) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f2 + (3 * p1 - p0 - 3 * p2 + p3) * f2 * f);
}

/** The meander's displacement at arc length s, in -1..1 by construction. `wavelength` = one full
 * bend (left and back), same units as s.
 *
 * Smooth, low-frequency and river-like: the main octave's knots mostly alternate sides (a knot
 * every half wavelength) with random bend sizes, and its arc length is domain-warped by an even
 * slower noise so the bends vary in length (the warp's slope is <= ~0.4, so it never folds back). A
 * weak second octave at ~0.47x adds irregularity without tightening the bends much. Every term is
 * Catmull-Rom (C1), so the centreline bends round instead of kinking; nothing is clamped (a clamp
 * flattens the peaks into straight runs with corners). Bound: each octave <= 1.25, weights
 * 0.85 + 0.15 over 1.25. */
export function meanderNoise(s: number, wavelength: number, seed: number): number {
  const k = Math.max(1e-6, wavelength * 0.5);
  const sw = s + 0.4 * k * crNoise1(s / (3 * k) + 0.37, 2, seed, false);
  const v = 0.85 * crNoise1(sw / k, 0, seed, true) + 0.15 * crNoise1(sw / (0.47 * k) + 5.3, 1, seed, false);
  return clamp(v / 1.25, -1, 1); // the clamp is a no-op by the bound above; kept as a guard
}

const S2 = 0.7071067811865476;
const GX = new Float64Array([1, -1, 0, 0, S2, -S2, S2, -S2]);
const GY = new Float64Array([0, 0, 1, -1, S2, S2, -S2, -S2]);

/** 2D gradient noise (as landmass.ts), about -1..1. */
function gnoise2(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  let h = hash3(ix, iy, seed) >>> 29;
  const n00 = GX[h] * fx + GY[h] * fy;
  h = hash3(ix + 1, iy, seed) >>> 29;
  const n10 = GX[h] * (fx - 1) + GY[h] * fy;
  h = hash3(ix, iy + 1, seed) >>> 29;
  const n01 = GX[h] * fx + GY[h] * (fy - 1);
  h = hash3(ix + 1, iy + 1, seed) >>> 29;
  const n11 = GX[h] * (fx - 1) + GY[h] * (fy - 1);
  const a = n00 + u * (n10 - n00);
  const b = n01 + u * (n11 - n01);
  return (a + v * (b - a)) * 1.4142135623730951;
}

/** Bank roughness noise at a world point, about -1..1 (2 octaves). */
function bankNoise(wx: number, wy: number, f: number, seed: number): number {
  return gnoise2(wx * f, wy * f, seed) * 0.7 + gnoise2(wx * f * 2.07 + 3.1, wy * f * 2.07 - 7.9, seed ^ 0x2545) * 0.3;
}

// ------------------------------------------------------------------------------ spline

/** Drop consecutive points closer than `eps` world px (a double-click lands twice). */
export function dedupePoints(points: ReadonlyArray<RiverPoint>, eps = 0.5): RiverPoint[] {
  const out: RiverPoint[] = [];
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const q = out[out.length - 1];
    if (!q || Math.abs(p.x - q.x) + Math.abs(p.y - q.y) >= eps) out.push({ x: p.x, y: p.y });
  }
  return out;
}

/** Centripetal Catmull-Rom (alpha 0.5) through every point, as a dense polyline (flat x,y pairs)
 * with about `step` world px between vertices. The ends get reflected phantom points. */
export function catmullRom(points: ReadonlyArray<RiverPoint>, step = 4): Float64Array {
  const n = points.length;
  if (n === 0) return new Float64Array(0);
  if (n === 1) return new Float64Array([points[0].x, points[0].y]);
  const P = (i: number): RiverPoint => {
    if (i < 0) return { x: 2 * points[0].x - points[1].x, y: 2 * points[0].y - points[1].y };
    if (i >= n) return { x: 2 * points[n - 1].x - points[n - 2].x, y: 2 * points[n - 1].y - points[n - 2].y };
    return points[i];
  };
  const out: number[] = [points[0].x, points[0].y];
  for (let i = 0; i < n - 1; i++) {
    const p0 = P(i - 1);
    const p1 = P(i);
    const p2 = P(i + 1);
    const p3 = P(i + 2);
    // Knot spacing = sqrt(distance) (centripetal); tiny epsilon keeps coincident points finite.
    const t0 = 0;
    const t1 = t0 + Math.sqrt(Math.sqrt(sq(p1.x - p0.x) + sq(p1.y - p0.y))) + 1e-6;
    const t2 = t1 + Math.sqrt(Math.sqrt(sq(p2.x - p1.x) + sq(p2.y - p1.y))) + 1e-6;
    const t3 = t2 + Math.sqrt(Math.sqrt(sq(p3.x - p2.x) + sq(p3.y - p2.y))) + 1e-6;
    const chord = Math.sqrt(sq(p2.x - p1.x) + sq(p2.y - p1.y));
    const pieces = Math.max(1, Math.ceil(chord / step));
    for (let k = 1; k <= pieces; k++) {
      const t = t1 + ((t2 - t1) * k) / pieces;
      // Barry-Goldman pyramid.
      const a1x = ((t1 - t) * p0.x + (t - t0) * p1.x) / (t1 - t0);
      const a1y = ((t1 - t) * p0.y + (t - t0) * p1.y) / (t1 - t0);
      const a2x = ((t2 - t) * p1.x + (t - t1) * p2.x) / (t2 - t1);
      const a2y = ((t2 - t) * p1.y + (t - t1) * p2.y) / (t2 - t1);
      const a3x = ((t3 - t) * p2.x + (t - t2) * p3.x) / (t3 - t2);
      const a3y = ((t3 - t) * p2.y + (t - t2) * p3.y) / (t3 - t2);
      const b1x = ((t2 - t) * a1x + (t - t0) * a2x) / (t2 - t0);
      const b1y = ((t2 - t) * a1y + (t - t0) * a2y) / (t2 - t0);
      const b2x = ((t3 - t) * a2x + (t - t1) * a3x) / (t3 - t1);
      const b2y = ((t3 - t) * a2y + (t - t1) * a3y) / (t3 - t1);
      out.push(((t2 - t) * b1x + (t - t1) * b2x) / (t2 - t1), ((t2 - t) * b1y + (t - t1) * b2y) / (t2 - t1));
    }
    // The spline passes through every control point exactly.
    out[out.length - 2] = p2.x;
    out[out.length - 1] = p2.y;
  }
  return new Float64Array(out);
}

/** Polyline length (flat x,y pairs). */
export function polylineLength(xy: Float64Array): number {
  let L = 0;
  for (let i = 2; i < xy.length; i += 2) L += Math.sqrt(sq(xy[i] - xy[i - 2]) + sq(xy[i + 1] - xy[i - 1]));
  return L;
}

/** ARC-LENGTH SAMPLER: points at arc length 0, spacing, 2*spacing, ... along the polyline, plus
 * the exact end point (so the last step may be shorter). Returns flat x,y pairs and each sample's
 * arc length. */
export function resampleEven(xy: Float64Array, spacing: number): { xy: Float64Array; s: Float64Array; length: number } {
  const n = xy.length / 2;
  if (n < 2) return { xy: xy.slice(), s: new Float64Array(n), length: 0 };
  const length = polylineLength(xy);
  const count = Math.max(1, Math.ceil(length / spacing - 1e-9)) + 1;
  const out = new Float64Array(count * 2);
  const outS = new Float64Array(count);
  out[0] = xy[0];
  out[1] = xy[1];
  let seg = 0;
  let segStart = 0; // arc length at vertex `seg`
  let segLen = Math.sqrt(sq(xy[2] - xy[0]) + sq(xy[3] - xy[1]));
  for (let k = 1; k < count - 1; k++) {
    const target = k * spacing;
    while (segStart + segLen < target && seg < n - 2) {
      segStart += segLen;
      seg++;
      segLen = Math.sqrt(sq(xy[2 * seg + 2] - xy[2 * seg]) + sq(xy[2 * seg + 3] - xy[2 * seg + 1]));
    }
    const u = segLen > 0 ? clamp((target - segStart) / segLen, 0, 1) : 0;
    out[2 * k] = xy[2 * seg] + (xy[2 * seg + 2] - xy[2 * seg]) * u;
    out[2 * k + 1] = xy[2 * seg + 1] + (xy[2 * seg + 3] - xy[2 * seg + 1]) * u;
    outS[k] = target;
  }
  out[2 * count - 2] = xy[2 * n - 2];
  out[2 * count - 1] = xy[2 * n - 1];
  outS[count - 1] = length;
  return { xy: out, s: outS, length };
}

// ------------------------------------------------------------------------------ profile

const smoothstep = (e0: number, e1: number, x: number) => {
  if (e1 <= e0) return x >= e1 ? 1 : 0;
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Length over which a faded-in source ramps from 0 to its tapered width. */
export function fadeLength(length: number, width: number): number {
  return Math.min(length * 0.25, Math.max(32, width * 8));
}

/** Full width (world px) at arc length s of a river `length` long. */
export function riverWidthAt(s: number, length: number, p: Pick<RiverParams, 'width' | 'fadeIn' | 'taper'>): number {
  if (length <= 0) return p.fadeIn ? 0 : p.width * (p.taper ? TAPER_MIN : 1);
  const t = clamp(s / length, 0, 1);
  let w = p.width;
  if (p.taper) w *= TAPER_MIN + (1 - TAPER_MIN) * Math.sqrt(t);
  if (p.fadeIn) w *= smoothstep(0, fadeLength(length, p.width), s);
  return w;
}

/** The meander envelope: 0 at the source and mouth, 1 once the river is ~2 meander distances (or
 * half a bend, if longer) in - a ramp shorter than a bend would bend the river sharply there. */
export function meanderEnvelope(s: number, length: number, meander: number, wavelength = 0): number {
  const ramp = Math.min(Math.max(2 * meander, 0.5 * wavelength), length / 4);
  return smoothstep(0, ramp, s) * smoothstep(0, ramp, length - s);
}

// ------------------------------------------------------------------------------ stroke

/** A river ready to rasterise or preview: evenly spaced centreline samples with half-widths.
 * Typed arrays only, so it posts to a worker as is. */
export interface RiverStroke {
  /** Flat x,y pairs, world px. */
  xy: Float64Array;
  /** Half-width per sample, world px. */
  hw: Float64Array;
  length: number;
  /** World-px bounds of the river INCLUDING its banks and their roughness band. */
  bounds: { x0: number; y0: number; x1: number; y1: number };
  width: number;
  roughness: number;
  seed: number;
}

/** Sample spacing along the centreline (world px). Capped so a huge river stays <= 50k samples. */
export function riverSpacing(length: number): number {
  return Math.max(2, length / 50000);
}

/** One full meander bend (world px). It scales with the river's width (real rivers bend every
 * ~7-10 widths; so do Wonderdraft's, screenshot 14) and with the meander distance, so a bend is
 * never tighter than the channel: a half-bend of >= 3.5 widths and >= 1.4 meander distances keeps
 * the centreline's radius of curvature above the half-width even at a full-size swing. */
export const meanderWavelength = (meander: number, width: number = RIVER_DEFAULTS.width) => 2 * Math.max(12, 3.5 * width, 1.4 * meander);

/** Box-filter a polyline (flat x,y pairs) `passes` times with a radius of `r` vertices. The window
 * shrinks symmetrically near the ends, so the first and last vertices never move. */
export function smoothPolyline(xy: Float64Array, r: number, passes: number): Float64Array {
  const n = xy.length / 2;
  if (r < 1 || n < 3) return xy;
  let src = xy;
  const cx = new Float64Array(n + 1);
  const cy = new Float64Array(n + 1);
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < n; i++) {
      cx[i + 1] = cx[i] + src[2 * i];
      cy[i + 1] = cy[i] + src[2 * i + 1];
    }
    const out = new Float64Array(n * 2);
    for (let i = 0; i < n; i++) {
      const ri = Math.min(r, i, n - 1 - i);
      const c = 2 * ri + 1;
      out[2 * i] = ri ? (cx[i + ri + 1] - cx[i - ri]) / c : src[2 * i];
      out[2 * i + 1] = ri ? (cy[i + ri + 1] - cy[i - ri]) / c : src[2 * i + 1];
    }
    src = out;
  }
  return src;
}

/** Build the river's stroke: spline -> even samples -> meander -> even samples -> widths.
 * Null with fewer than 2 distinct points. `minSpacing` > 2 gives a coarser stroke for the live
 * preview at low zoom (the laid river always uses the default). */
export function buildRiverStroke(points: ReadonlyArray<RiverPoint>, params: RiverParams, minSpacing = 2): RiverStroke | null {
  const pts = dedupePoints(points);
  if (pts.length < 2) return null;
  const p = params;
  const spline = catmullRom(pts, 4);
  const L0 = polylineLength(spline);
  if (L0 < 1) return null;
  const base = resampleEven(spline, Math.max(minSpacing, riverSpacing(L0)));
  let line = base.xy;
  if (p.meander > 0) {
    const n = base.s.length;
    const moved = new Float64Array(n * 2);
    const wl = meanderWavelength(p.meander, p.width);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1);
      const b = Math.min(n - 1, i + 1);
      let tx = base.xy[2 * b] - base.xy[2 * a];
      let ty = base.xy[2 * b + 1] - base.xy[2 * a + 1];
      const tl = Math.sqrt(tx * tx + ty * ty);
      if (tl > 0) {
        tx /= tl;
        ty /= tl;
      }
      const off = p.meander * meanderEnvelope(base.s[i], base.length, p.meander, wl) * meanderNoise(base.s[i], wl, p.seed);
      // Normal = tangent rotated 90 degrees.
      moved[2 * i] = base.xy[2 * i] - ty * off;
      moved[2 * i + 1] = base.xy[2 * i + 1] + tx * off;
    }
    // Where the clicked course itself bends hard, pushing along its normal can still pinch the
    // inside of a bend; two passes of a ~one-width box filter round that off (in world px, so the
    // coarser preview smooths the same). Each output is an average of points within `meander` of
    // their course points, so it stays within `meander` of the (barely sagged) averaged course.
    line = smoothPolyline(moved, Math.round((0.5 * p.width) / (base.length / Math.max(1, n - 1))), 2);
  }
  const L1 = polylineLength(line);
  const fin = resampleEven(line, Math.max(minSpacing, riverSpacing(L1)));
  const n = fin.s.length;
  const hw = new Float64Array(n);
  let maxHw = 0;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    hw[i] = riverWidthAt(fin.s[i], fin.length, p) * 0.5;
    if (hw[i] > maxHw) maxHw = hw[i];
    const x = fin.xy[2 * i];
    const y = fin.xy[2 * i + 1];
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  const m = maxHw + roughAmp(maxHw, p.roughness) + 4;
  return { xy: fin.xy, hw, length: fin.length, bounds: { x0: x0 - m, y0: y0 - m, x1: x1 + m, y1: y1 + m }, width: p.width, roughness: p.roughness, seed: p.seed };
}

/** How far roughness may push a bank in or out (world px) where the half-width is `h`. Never more
 * than 0.6 h, so the banks can't meet over the centreline: a thin (tapered / faded-in) stretch
 * stays one continuous channel instead of breaking into beads. */
function roughAmp(h: number, roughness: number): number {
  return roughness * Math.min(0.45 * h + 1, 0.6 * h);
}

// ------------------------------------------------------------------------------ rasterise

export interface RiverGeometry {
  /** World px. */
  width: number;
  height: number;
  /** Mask px per world px. */
  scale: number;
  /** Mask px per tile side. */
  tileSize: number;
  /** Plan/10 GLB7: a globe (equirect) map - x wraps at `width`. Omitted = flat. */
  wrapX?: boolean;
}

/** Globe maps: the course with each point moved by whole periods (+-W) to be the shorter way
 * round from the point before it. The source point never moves (it seeds the river). */
export function unwrapRiverPoints(points: ReadonlyArray<RiverPoint>, width: number): RiverPoint[] {
  const out: RiverPoint[] = [];
  for (const p of points) {
    const q = out[out.length - 1];
    if (!q) {
      out.push({ x: p.x, y: p.y });
      continue;
    }
    const k = Math.round((q.x - p.x) / width);
    out.push({ x: p.x + k * width, y: p.y });
  }
  return out;
}

/** The period shifts (multiples of W) at which a copy of the stroke reaches the map: [0] unless
 * the geometry wraps. 0 (when present) first. */
export function riverShifts(stroke: Pick<RiverStroke, 'bounds'>, g: RiverGeometry): number[] {
  if (!g.wrapX) return [0];
  const W = g.width;
  const out: number[] = [];
  const k0 = Math.floor(-stroke.bounds.x1 / W);
  const k1 = Math.ceil((W - stroke.bounds.x0) / W);
  for (let k = k0; k <= k1; k++) {
    const sx = k * W;
    if (stroke.bounds.x1 + sx > 0 && stroke.bounds.x0 + sx < W) out.push(sx);
  }
  out.sort((a, b) => Math.abs(a) - Math.abs(b) || a - b);
  return out;
}

const tileKeyOf = (tx: number, ty: number) => ty * 65536 + tx;

/** Anti-aliasing ramp in mask px (as the landmass generator's ~1.5 px coast). */
const AA_MASK_PX = 1.5;

/** Segment indices per tile key the river touches (with its margin). */
export function riverTileBuckets(stroke: RiverStroke, g: RiverGeometry, shiftX = 0): Map<number, number[]> {
  const buckets = new Map<number, number[]>();
  const s = g.scale;
  const tws = g.tileSize / s;
  const tilesX = Math.ceil(Math.ceil(g.width * s) / g.tileSize);
  const tilesY = Math.ceil(Math.ceil(g.height * s) / g.tileSize);
  const aaW = AA_MASK_PX / s;
  const n = stroke.hw.length;
  for (let i = 0; i < n - 1; i++) {
    const m = Math.max(stroke.hw[i], stroke.hw[i + 1]);
    const r = m + roughAmp(m, stroke.roughness) + aaW + 1 / s;
    const ax = stroke.xy[2 * i] + shiftX;
    const ay = stroke.xy[2 * i + 1];
    const bx = stroke.xy[2 * i + 2] + shiftX;
    const by = stroke.xy[2 * i + 3];
    const tx0 = Math.max(0, Math.floor((Math.min(ax, bx) - r) / tws));
    const ty0 = Math.max(0, Math.floor((Math.min(ay, by) - r) / tws));
    const tx1 = Math.min(tilesX - 1, Math.floor((Math.max(ax, bx) + r) / tws));
    const ty1 = Math.min(tilesY - 1, Math.floor((Math.max(ay, by) + r) / tws));
    if (shiftX !== 0 && tx1 < tx0) continue; // a shifted (globe) copy's segment off the map
    for (let ty = ty0; ty <= ty1; ty++)
      for (let tx = tx0; tx <= tx1; tx++) {
        const k = tileKeyOf(tx, ty);
        let b = buckets.get(k);
        if (!b) buckets.set(k, (b = []));
        b.push(i);
      }
  }
  return buckets;
}

/** Rough work estimate in mask px (sum of segment boxes) - decides main thread vs worker. */
export function riverJobArea(stroke: RiverStroke, g: RiverGeometry): number {
  const s = g.scale;
  const aaW = AA_MASK_PX / s;
  let area = 0;
  for (let i = 0; i < stroke.hw.length - 1; i++) {
    const m = Math.max(stroke.hw[i], stroke.hw[i + 1]);
    const r = m + roughAmp(m, stroke.roughness) + aaW;
    const w = (Math.abs(stroke.xy[2 * i + 2] - stroke.xy[2 * i]) + 2 * r) * s;
    const h = (Math.abs(stroke.xy[2 * i + 3] - stroke.xy[2 * i + 1]) + 2 * r) * s;
    area += w * h;
  }
  return area;
}

interface Scratch {
  e: Float64Array;
  h: Float64Array;
  gen: Uint32Array;
  cur: number;
  rowMin: Int32Array;
  rowMax: Int32Array;
}

function newScratch(ts: number): Scratch {
  return { e: new Float64Array(ts * ts), h: new Float64Array(ts * ts), gen: new Uint32Array(ts * ts), cur: 0, rowMin: new Int32Array(ts), rowMax: new Int32Array(ts) };
}

/** The river's coverage on one tile, max-ed into `existing` (which is not modified). Returns the
 * new tile bytes, or null when the river adds nothing there. */
export function rasterizeRiverTile(stroke: RiverStroke, g: RiverGeometry, key: number, segs: ReadonlyArray<number>, existing: Uint8Array | null, scratch?: Scratch, shiftX = 0): Uint8Array | null {
  const ts = g.tileSize;
  const s = g.scale;
  const tx = key % 65536;
  const ty = Math.floor(key / 65536);
  const ox = tx * ts;
  const oy = ty * ts;
  const maskW = Math.ceil(g.width * s);
  const maskH = Math.ceil(g.height * s);
  const lim = Math.min(ts, maskW - ox);
  const limY = Math.min(ts, maskH - oy);
  if (lim <= 0 || limY <= 0) return null;
  const sc = scratch ?? newScratch(ts);
  const E = sc.e;
  const H = sc.h;
  const G = sc.gen;
  // A generation stamp marks which E/H entries belong to this tile: no per-tile clear.
  const gen = (sc.cur = (sc.cur + 1) >>> 0 || 1);
  const rowMin = sc.rowMin.fill(ts, 0, limY);
  const rowMax = sc.rowMax.fill(-1, 0, limY);
  const aaW = AA_MASK_PX / s;
  let any = false;
  for (const i of segs) {
    const m = Math.max(stroke.hw[i], stroke.hw[i + 1]);
    const r = m + roughAmp(m, stroke.roughness) + aaW;
    const ax = stroke.xy[2 * i] + shiftX;
    const ay = stroke.xy[2 * i + 1];
    const dx = stroke.xy[2 * i + 2] + shiftX - ax;
    const dy = stroke.xy[2 * i + 3] - ay;
    const ly0 = Math.max(0, Math.floor((Math.min(ay, ay + dy) - r) * s) - oy);
    const ly1 = Math.min(limY - 1, Math.ceil((Math.max(ay, ay + dy) + r) * s) - oy);
    if (ly1 < ly0) continue;
    const len2 = dx * dx + dy * dy;
    const h0 = stroke.hw[i];
    const dh = stroke.hw[i + 1] - h0;
    for (let ly = ly0; ly <= ly1; ly++) {
      const wy = (oy + ly + 0.5) / s;
      // This row's span of the capsule: the part of the segment within r of the row, +- r.
      // (Any point within r of the segment is within r of a segment point whose y is within r.)
      let u0 = 0;
      let u1 = 1;
      if (dy !== 0) {
        const a = (wy - r - ay) / dy;
        const b = (wy + r - ay) / dy;
        u0 = a < b ? a : b;
        u1 = a < b ? b : a;
        if (u0 < 0) u0 = 0;
        if (u1 > 1) u1 = 1;
        if (u1 < u0) continue;
      } else if (Math.abs(wy - ay) > r) continue;
      const xa = ax + u0 * dx;
      const xb = ax + u1 * dx;
      const lx0 = Math.max(0, Math.floor(((xa < xb ? xa : xb) - r) * s) - ox);
      const lx1 = Math.min(lim - 1, Math.ceil(((xa < xb ? xb : xa) + r) * s) - ox);
      if (lx1 < lx0) continue;
      if (lx0 < rowMin[ly]) rowMin[ly] = lx0;
      if (lx1 > rowMax[ly]) rowMax[ly] = lx1;
      any = true;
      const py = wy - ay;
      const row = ly * ts;
      for (let lx = lx0; lx <= lx1; lx++) {
        const px = (ox + lx + 0.5) / s - ax;
        let u = len2 > 0 ? (px * dx + py * dy) / len2 : 0;
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        const qx = px - u * dx;
        const qy = py - u * dy;
        const h = h0 + u * dh;
        const e = Math.sqrt(qx * qx + qy * qy) - h;
        const idx = row + lx;
        if (G[idx] !== gen || e < E[idx]) {
          G[idx] = gen;
          E[idx] = e;
          H[idx] = h;
        }
      }
    }
  }
  if (!any) return null;

  const rough = stroke.roughness;
  const nf = 1 / Math.max(6, stroke.width * 0.6);
  const seed = (stroke.seed ^ 0x6b43a9b5) | 0;
  let out: Uint8Array | null = null;
  for (let ly = 0; ly < limY; ly++) {
    const row = ly * ts;
    for (let lx = rowMin[ly], end = rowMax[ly]; lx <= end; lx++) {
      const idx = row + lx;
      if (G[idx] !== gen) continue;
      let e = E[idx];
      if (rough > 0) {
        const amp = roughAmp(H[idx], rough);
        if (e - amp >= aaW * 0.5) continue;
        // Noise at the unwrapped position (globe copies): the banks continue across the seam.
        if (e + amp > -aaW) e -= amp * bankNoise((ox + lx + 0.5) / s - shiftX, (oy + ly + 0.5) / s, nf, seed);
      }
      const cov = 0.5 - e / aaW;
      if (cov <= 0) continue;
      const v = cov >= 1 ? 255 : Math.round(cov * 255);
      if (v === 0) continue;
      const old = existing ? existing[idx] : 0;
      if (v <= old) continue;
      if (!out) out = existing ? existing.slice() : new Uint8Array(ts * ts);
      out[idx] = v;
    }
  }
  return out;
}

/** RASTER SEGMENTS. The stroke's 2 px samples, simplified (Douglas-Peucker in x, y AND
 * half-width) to within `tol` world px, with no chord longer than about one river width - so a
 * straight run is a few capsules instead of thousands of overlapping ones, while every wiggle and
 * the taper stay within `tol`. Deterministic: same stroke + tol = same segments. */
export function rasterSegments(stroke: RiverStroke, tol: number): RiverStroke {
  const n = stroke.hw.length;
  if (n <= 2) return stroke;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const { xy, hw } = stroke;
  const stack: number[] = [0, n - 1];
  while (stack.length) {
    const b = stack.pop()!;
    const a = stack.pop()!;
    if (b - a < 2) continue;
    const ax = xy[2 * a];
    const ay = xy[2 * a + 1];
    const ah = hw[a];
    const dx = xy[2 * b] - ax;
    const dy = xy[2 * b + 1] - ay;
    const dh = hw[b] - ah;
    const l2 = dx * dx + dy * dy + dh * dh;
    let worst = -1;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const px = xy[2 * i] - ax;
      const py = xy[2 * i + 1] - ay;
      const ph = hw[i] - ah;
      let u = l2 > 0 ? (px * dx + py * dy + ph * dh) / l2 : 0;
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      const ex = px - u * dx;
      const ey = py - u * dy;
      const eh = ph - u * dh;
      const d = ex * ex + ey * ey + eh * eh;
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    const cap = Math.max(8, 2 * (Math.max(ah, hw[b]) + 2));
    if (worst > tol * tol || dx * dx + dy * dy > cap * cap) {
      if (worst <= tol * tol) at = (a + b) >> 1; // only too long: split in the middle
      keep[at] = 1;
      stack.push(a, at, at, b);
    }
  }
  let m = 0;
  for (let i = 0; i < n; i++) m += keep[i];
  const oxy = new Float64Array(m * 2);
  const ohw = new Float64Array(m);
  for (let i = 0, k = 0; i < n; i++)
    if (keep[i]) {
      oxy[2 * k] = xy[2 * i];
      oxy[2 * k + 1] = xy[2 * i + 1];
      ohw[k] = hw[i];
      k++;
    }
  return { ...stroke, xy: oxy, hw: ohw };
}

/** Raster segments for a geometry: a tenth of a mask px of tolerance (<= ~17 levels at a bank). */
export const rasterSegmentsFor = (stroke: RiverStroke, g: RiverGeometry) => rasterSegments(stroke, 0.1 / g.scale);

export interface RiverPlan {
  stroke: RiverStroke | null;
  /** Tiles the river may touch: send copies of the existing ones to `runRiverJob`. */
  keys: number[];
}

/** Plan a river: its stroke and the tile keys its raster segments reach. */
export function planRiver(points: ReadonlyArray<RiverPoint>, params: RiverParams, geometry: RiverGeometry): RiverPlan {
  const stroke = buildRiverStroke(geometry.wrapX ? unwrapRiverPoints(points, geometry.width) : points, params);
  if (!geometry.wrapX) return { stroke, keys: stroke ? [...riverTileBuckets(rasterSegmentsFor(stroke, geometry), geometry).keys()] : [] };
  if (!stroke) return { stroke, keys: [] };
  const segs = rasterSegmentsFor(stroke, geometry);
  const keys = new Set<number>();
  for (const sx of riverShifts(stroke, geometry)) for (const k of riverTileBuckets(segs, geometry, sx).keys()) keys.add(k);
  return { stroke, keys: [...keys] };
}

export interface RiverJobInput {
  geometry: RiverGeometry;
  stroke: RiverStroke;
  /** Copies (or read-only views) of the existing tiles the river may touch. */
  tiles: Array<[number, Uint8Array]>;
}

export interface RiverJobOutput {
  /** Finished tiles to install - only those the river changed. */
  tiles: Array<[number, Uint8Array]>;
  ms: number;
}

/** Rasterise a whole river, max-ed into the given existing tiles. The SAME function runs on the
 * main thread and in the worker, so both give the same bytes. */
export function runRiverJob(input: RiverJobInput): RiverJobOutput {
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
  const existing = new Map(input.tiles);
  const ts = input.geometry.tileSize;
  const scratch = newScratch(ts);
  const out: Array<[number, Uint8Array]> = [];
  const segs = rasterSegmentsFor(input.stroke, input.geometry);
  if (!input.geometry.wrapX) {
    const buckets = riverTileBuckets(segs, input.geometry);
    for (const key of [...buckets.keys()].sort((a, b) => a - b)) {
      const t = rasterizeRiverTile(segs, input.geometry, key, buckets.get(key)!, existing.get(key) ?? null, scratch);
      if (t) out.push([key, t]);
    }
  } else {
    // Globe: one pass per period copy of the stroke, each max-ed over what the ones before wrote.
    const written = new Map<number, Uint8Array>();
    for (const sx of riverShifts(input.stroke, input.geometry)) {
      const buckets = riverTileBuckets(segs, input.geometry, sx);
      for (const key of [...buckets.keys()].sort((a, b) => a - b)) {
        const t = rasterizeRiverTile(segs, input.geometry, key, buckets.get(key)!, written.get(key) ?? existing.get(key) ?? null, scratch, sx);
        if (t) written.set(key, t);
      }
    }
    for (const key of [...written.keys()].sort((a, b) => a - b)) out.push([key, written.get(key)!]);
  }
  return { tiles: out, ms: (typeof performance !== 'undefined' ? performance.now() : 0) - t0 };
}

/** Left and right bank polylines (flat x,y pairs) for the preview overlay; `every` keeps one
 * sample in N. */
export function riverBanks(stroke: RiverStroke, every = 1): { left: Float64Array; right: Float64Array; centre: Float64Array } {
  const n = stroke.hw.length;
  const idx: number[] = [];
  for (let i = 0; i < n; i += Math.max(1, every)) idx.push(i);
  if (idx[idx.length - 1] !== n - 1) idx.push(n - 1);
  const left = new Float64Array(idx.length * 2);
  const right = new Float64Array(idx.length * 2);
  const centre = new Float64Array(idx.length * 2);
  idx.forEach((i, k) => {
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    let tx = stroke.xy[2 * b] - stroke.xy[2 * a];
    let ty = stroke.xy[2 * b + 1] - stroke.xy[2 * a + 1];
    const tl = Math.sqrt(tx * tx + ty * ty) || 1;
    tx /= tl;
    ty /= tl;
    const x = stroke.xy[2 * i];
    const y = stroke.xy[2 * i + 1];
    const h = stroke.hw[i];
    centre[2 * k] = x;
    centre[2 * k + 1] = y;
    left[2 * k] = x - ty * h;
    left[2 * k + 1] = y + tx * h;
    right[2 * k] = x + ty * h;
    right[2 * k + 1] = y - tx * h;
  });
  return { left, right, centre };
}
