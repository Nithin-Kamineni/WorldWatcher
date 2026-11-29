/** Light maths shared by the map editor's live lighting preview (editor/render/LightRenderer.ts)
 * and the play map's lighting layer (map/render/lights.ts) - ONE falloff, ONE flicker, ONE
 * occlusion rule, so a torch looks the same in both (Phase 7, Plan/03 §10).
 *
 *  - Falloff: full in the bright radius, half in the dim ring, soft edges (`lightFalloff`; the GLSL
 *    / WGSL twin is engine/shaders/light.ts - keep them in step, `lightMath.test.ts` pins this one).
 *  - Flicker: integer-hash value noise over time (torch) or a smooth triangle wave (pulse) - no
 *    Math.random, no sin, so the golden in the test is exact on every machine.
 *  - Occlusion: the play map's line-of-sight sweep, `utils/visibility.ts` `computeVisibilityPolygon`
 *    - never a fork of it. Walls + CLOSED doors block (`sightBlockingSegments`), `ignoreWalls` lights
 *    get a plain circle. `LightPolygonCache` memoises each light's polygon by its position / radius
 *    and a hash of the segments actually in its range, so moving one light (or a wall far away)
 *    re-sweeps only what it touches.
 *
 * Everything here is IMAGE px; radii arrive in FEET and go through `ppf` (image px per foot). Pure. */
import { computeVisibilityPolygon, type VisibilitySegment } from '../../../utils/visibility';

export type LightFlickerKind = 'none' | 'torch' | 'pulse';

/** The part of a light this module needs (editor LightItem and play-map FloorLight both fit). */
export interface LightLike {
  id: string;
  x: number;
  y: number;
  /** Feet. */
  bright: number;
  dim: number;
  colour: string;
  intensity?: number;
  flicker?: LightFlickerKind;
  ignoreWalls?: boolean;
}

// ------------------------------------------------------------------------------ falloff

/** Width of the soft edges, image px, for a light whose dim radius is `dimPx`. */
export function lightSoftness(dimPx: number): number {
  return Math.max(dimPx * 0.06, 2);
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0 || 1e-6)));
  return t * t * (3 - 2 * t);
}

/** Light level 0..1 at distance `d` (image px) from a light with these radii (image px): ~1 in
 * the bright radius, ~0.5 in the dim ring, 0 beyond, with soft edges and a gentle fall towards
 * the rim. engine/shaders/light.ts `falloff()` is the same function. */
export function lightFalloff(d: number, brightPx: number, dimPx: number): number {
  const dim = Math.max(dimPx, brightPx);
  if (!(dim > 0)) return 0;
  const soft = lightSoftness(dim);
  const inner = brightPx > 0 ? 1 - smoothstep(brightPx - soft, brightPx + soft, d) : 0;
  const outer = 1 - smoothstep(dim - 2 * soft, dim, d);
  const r = d / dim;
  const shape = 1 - 0.25 * r * r;
  return Math.max(0, (0.5 + 0.5 * inner) * outer * shape) + 0;
}

/** The radius (image px) a light reaches: its dim radius, or the bright one if larger. */
export function lightReachPx(l: Pick<LightLike, 'bright' | 'dim'>, ppf: number): number {
  return Math.max(l.dim, l.bright) * ppf;
}

// ------------------------------------------------------------------------------ flicker

/** 32-bit integer hash (lowbias32). */
export function hash32(n: number): number {
  let x = n >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

/** FNV-1a over a light's id: its flicker phase (two torches never flicker in step). */
export function lightSeed(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Value noise 0..1 at time step `t` (steps; fractional = interpolated) for one seed. */
function valueNoise(seed: number, t: number): number {
  const i = Math.floor(t);
  const f = t - i;
  const a = hash32((seed ^ Math.imul(i, 0x9e3779b1)) >>> 0) / 4294967296;
  const b = hash32((seed ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0) / 4294967296;
  const u = f * f * (3 - 2 * f);
  return a + (b - a) * u;
}

/** Brightness multiplier (0..1] at `ms` for a flicker kind. 'none' = 1. Torch: two octaves of
 * hashed value noise (~8 and ~19 steps a second) between ~0.72 and 1. Pulse: a smooth triangle wave
 * every 2.4 s between 0.7 and 1. Deterministic per (kind, ms, seed). */
export function flickerValue(kind: LightFlickerKind | undefined, ms: number, seed: number): number {
  if (!kind || kind === 'none') return 1;
  if (kind === 'torch') {
    const n1 = valueNoise(seed, ms / 125);
    const n2 = valueNoise(hash32(seed + 1), ms / 53);
    return 0.72 + 0.28 * (0.65 * n1 + 0.35 * n2);
  }
  const phase = (seed % 2400) / 2400;
  const x = ms / 2400 + phase;
  const tri = Math.abs(x - Math.floor(x) - 0.5) * 2; // 1 -> 0 -> 1
  const s = tri * tri * (3 - 2 * tri);
  return 0.7 + 0.3 * s;
}

/** True when any light animates (the renderer then redraws per frame; otherwise only on change). */
export function anyFlicker(lights: readonly Pick<LightLike, 'flicker'>[]): boolean {
  for (const l of lights) if (l.flicker && l.flicker !== 'none') return true;
  return false;
}

// ------------------------------------------------------------------------------ colour

/** '#rrggbb' -> [r, g, b] 0..1 (warm white for junk). */
export function lightRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return [1, 0.85, 0.6];
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** Night filter colour + strength -> the multiply factor of fully dark ground (the "ambient
 * darkness" tint): a dark, colour-tinted value, mixed from white by `strength`. */
export function ambientMultiply(colour: string, strength: number): [number, number, number] {
  const [r, g, b] = lightRgb(colour);
  const s = Math.min(1, Math.max(0, strength));
  const dark = (c: number) => c * 0.55 + 0.04;
  return [1 + (dark(r) - 1) * s, 1 + (dark(g) - 1) * s, 1 + (dark(b) - 1) * s];
}

/** The play map's night colour (a floor's ambient has no colour of its own - FILTER_DEFAULTS.night). */
export const PLAY_NIGHT_COLOUR = '#1a2a55';

// ------------------------------------------------------------------------------ occlusion

/** A circle ring (flat [x, y, ...]) - the polygon of a light that ignores walls. */
export function circleRing(x: number, y: number, r: number, n = 72): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    // Rotate a unit vector by 2pi/n with a fixed rotation matrix (no per-vertex trig drift matters).
    const a = (i / n) * Math.PI * 2;
    out.push(x + Math.cos(a) * r, y + Math.sin(a) * r);
  }
  return out;
}

/** Segments whose bbox meets the circle's bbox (what can occlude this light). */
export function segmentsNear(segments: readonly VisibilitySegment[], x: number, y: number, r: number): VisibilitySegment[] {
  const out: VisibilitySegment[] = [];
  for (const s of segments) {
    if (Math.max(s.x1, s.x2) < x - r || Math.min(s.x1, s.x2) > x + r || Math.max(s.y1, s.y2) < y - r || Math.min(s.y1, s.y2) > y + r) continue;
    out.push(s);
  }
  return out;
}

/** Order-sensitive hash of a segment list (the memo key's "walls in range" half). */
export function segmentsHash(segments: readonly VisibilitySegment[]): number {
  let h = 0x811c9dc5 ^ segments.length;
  for (const s of segments) {
    h = hash32(h ^ Math.round(s.x1 * 8));
    h = hash32(h ^ Math.round(s.y1 * 8));
    h = hash32(h ^ Math.round(s.x2 * 8));
    h = hash32(h ^ Math.round(s.y2 * 8));
  }
  return h;
}

/** The lit polygon of one light (flat ring, image px): the visibility sweep bounded by its reach,
 * or a circle when it ignores walls. Empty when it reaches nothing. */
export function lightPolygon(x: number, y: number, reachPx: number, segments: readonly VisibilitySegment[], ignoreWalls: boolean): number[] {
  if (!(reachPx > 0)) return [];
  if (ignoreWalls || segments.length === 0) return circleRing(x, y, reachPx);
  return starOrder(x, y, computeVisibilityPolygon(x, y, reachPx, segments as VisibilitySegment[]));
}

/** The sweep's ring re-ordered by angle around (cx, cy). Every vertex is a ray hit from the centre,
 * so this is the same polygon - but `computeVisibilityPolygon` mixes its filler rays (0..2pi) with
 * endpoint rays (atan2, -pi..pi), so its ring walks part of the circle twice. A scanline / nonzero
 * fill (the fog) doesn't care; a triangle FAN does - the overlap would be lit twice. */
export function starOrder(cx: number, cy: number, ring: readonly number[]): number[] {
  const n = ring.length / 2;
  const idx: Array<{ a: number; i: number }> = [];
  for (let i = 0; i < n; i++) {
    let a = Math.atan2(ring[i * 2 + 1] - cy, ring[i * 2] - cx);
    if (a < 0) a += Math.PI * 2;
    idx.push({ a, i });
  }
  idx.sort((p, q) => p.a - q.a || p.i - q.i);
  const out: number[] = [];
  for (const { i } of idx) {
    const px = ring[i * 2];
    const py = ring[i * 2 + 1];
    const m = out.length;
    if (m >= 2 && Math.abs(out[m - 2] - px) < 1e-6 && Math.abs(out[m - 1] - py) < 1e-6) continue;
    out.push(px, py);
  }
  return out;
}

interface PolyEntry {
  x: number;
  y: number;
  reach: number;
  ignore: boolean;
  segHash: number;
  polygon: number[];
}

/** Per-light polygon memo. `get` re-sweeps a light only when its position, reach or wall-ignoring
 * changed, or when the walls IN ITS RANGE changed - so a far-away wall edit or another light's drag
 * costs nothing. `retain(ids)` drops lights that are gone. `sweeps` counts real sweeps (tests). */
export class LightPolygonCache {
  private entries = new Map<string, PolyEntry>();
  sweeps = 0;

  get(light: LightLike, ppf: number, segments: readonly VisibilitySegment[]): number[] {
    const reach = lightReachPx(light, ppf);
    const ignore = !!light.ignoreWalls;
    const near = ignore ? [] : segmentsNear(segments, light.x, light.y, reach);
    const segHash = ignore ? 0 : segmentsHash(near);
    const e = this.entries.get(light.id);
    if (e && e.x === light.x && e.y === light.y && e.reach === reach && e.ignore === ignore && e.segHash === segHash) return e.polygon;
    this.sweeps++;
    const polygon = lightPolygon(light.x, light.y, reach, near, ignore);
    this.entries.set(light.id, { x: light.x, y: light.y, reach, ignore, segHash, polygon });
    return polygon;
  }

  retain(ids: ReadonlySet<string>): void {
    for (const id of this.entries.keys()) if (!ids.has(id)) this.entries.delete(id);
  }

  clear(): void {
    this.entries.clear();
  }
}

/** A light's polygon as a triangle fan around its centre: positions (x, y pairs; vertex 0 = the
 * centre) and indices, ready for a Pixi MeshGeometry. The ring is closed back to its first vertex. */
export function fanGeometry(cx: number, cy: number, ring: readonly number[]): { positions: Float32Array; indices: Uint32Array } {
  const n = ring.length / 2;
  const positions = new Float32Array((n + 1) * 2);
  positions[0] = cx;
  positions[1] = cy;
  for (let i = 0; i < ring.length; i++) positions[i + 2] = ring[i];
  const indices = new Uint32Array(n * 3);
  for (let i = 0; i < n; i++) {
    indices[i * 3] = 0;
    indices[i * 3 + 1] = 1 + i;
    indices[i * 3 + 2] = 1 + ((i + 1) % n);
  }
  return { positions, indices };
}

/** Resolution of the light map render texture relative to the image: half size on small maps,
 * capped at 2048 px on the long edge (8K -> 1/4; light is soft, wall shadows get a ~4 px blur). */
export function lightMapScale(width: number, height: number): number {
  return Math.min(0.5, 2048 / Math.max(1, width, height));
}
