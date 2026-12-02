/** Plan 12 S12: the city / town generator. Pure, seeded, integer-hash - the same site and settings
 * always give the same town, to the 0.1 px (golden-tested in city.test.ts).
 *
 *   centre    - the canvas centre nudged to dry ground; a coast / lake town slides to front the
 *               water, a river town slides until the river runs through it
 *   wards     - convex cells (Voronoi by half-plane clipping against the nearest seeds) from seeds
 *               laid out by the layout: organic = a jittered sunflower spiral denser at the centre,
 *               grid = a rotated lattice along the main road / river, radial = rings and spokes
 *               round a keep, terraced = long rows along the contour
 *   wall      - the outline of the inner wards (raster + boundary trace + Douglas-Peucker + one
 *               Chaikin pass), pulled back to the shore where it would stand in water and cut there,
 *               cut again at each gate; towers every 40-60 m on stone walls; a citadel ring
 *   streets   - main streets = shortest paths along ward edges from each gate to the market (they
 *               join like a tree), carried on to the canvas edge as the arriving road, bridged
 *               over rivers; every other ward edge is a street or a slum lane, chained into long
 *               polylines at straight-ish junctions
 *   districts - claimed by rule (market at the centre, temple beside it, nobles uphill / away from
 *               the water, docks on the shore, crafts by the gates, slums against the wall and by
 *               the docks, residential fills the rest), split into quarters, one outline each
 *   buildings - each ward inset by its streets, split recursively into lots (perpendicular to the
 *               longest edge at a hashed 35-65 %), each lot inset into one convex building; lot size
 *               calibrated so the count lands near SIZE_BUILDINGS
 *   landmarks - chosen by RULE (inns at the gates, a tavern on the market, the guildhall in the
 *               craft quarter ...) with a `why` each; labels for the city, districts, main streets
 *               and landmarks.
 *
 * Trig is the polynomial sinT / cosT / atan2P below, never Math.sin / atan2. Image px throughout. */
import { hash3 } from '../../atlas/childDetail';
import type { PinTier } from '../../document/pins';
import { cosT, sinT } from '../../props/math';
import { cityName, NameBag } from './names';
import { SIZE_BUILDINGS, SIZE_RADIUS_M } from './settings';
import {
  DISTRICT_KINDS,
  type BuildingUse,
  type CityBuilding,
  type CityDistrict,
  type CityInput,
  type CityLabel,
  type CityLandmark,
  type CityPlaza,
  type CityResult,
  type CitySettings,
  type CitySize,
  type CityStreet,
  type CityWall,
  type CityWallGate,
  type DistrictKind,
  type LandmarkKind,
} from './types';

type Poly = number[];

const PI = 3.141592653589793;
const SIZE_INDEX: Record<CitySize, number> = { hamlet: 0, village: 1, town: 2, city: 3, metropolis: 4 };
const WARD_BUILDINGS = [3.5, 8, 14, 16, 18];
const MAX_STOREYS = [1, 2, 3, 4, 4];
const HARD_CAP = 12000;

const K_MARKET = 0;
const K_TEMPLE = 1;
const K_NOBLE = 2;
const K_DOCKS = 3;
const K_CRAFT = 4;
const K_SLUMS = 5;
const K_RES = 6;
const K_CASTLE = 7;
const K_OUT = 8;
/** Lot size per district kind (x the calibrated base lot). */
const LOT_FACTOR = [1.1, 1.6, 3.2, 2.4, 1.3, 0.55, 1, 3, 1];
/** How deep a building stands back from its street front, m (min, max). */
const FRONT_DEPTH_M: Record<BuildingUse, [number, number]> = { house: [8, 13], shop: [9, 14], inn: [12, 18], temple: [20, 34], hall: [14, 22], warehouse: [14, 24], keep: [24, 40], tower: [7, 10], manor: [14, 22], farm: [10, 16], stall: [2, 3] };
/** Largest footprint per use, m². */
const MAX_AREA_M2: Record<BuildingUse, number> = { house: 220, shop: 200, inn: 420, temple: 1100, hall: 650, warehouse: 750, keep: 1800, tower: 120, manor: 650, farm: 280, stall: 10 };

// --------------------------------------------------------------------------- maths

function atanP(z: number): number {
  const z2 = z * z;
  return z * (0.99997726 + z2 * (-0.33262347 + z2 * (0.19354346 + z2 * (-0.11643287 + z2 * (0.05265332 + z2 * -0.0117212)))));
}
/** atan2 from a fixed polynomial (|error| < 1e-5 rad), identical in every engine. */
export function atan2P(y: number, x: number): number {
  if (x === 0 && y === 0) return 0;
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  let r = ax >= ay ? atanP(ay / ax) : PI / 2 - atanP(ax / ay);
  if (x < 0) r = PI - r;
  return y < 0 ? -r : r;
}
const normDeg = (d: number) => ((d % 360) + 360) % 360;
/** Unit vector of a bearing (degrees clockwise from north; image y points down). */
const dirOf = (deg: number): [number, number] => [sinT(deg / 360), -cosT(deg / 360)];
const bearingOf = (dx: number, dy: number) => normDeg((atan2P(dx, -dy) * 180) / PI);
const r1 = (v: number) => Math.round(v * 10) / 10;
const q4 = (v: number) => Math.round(v * 4);

function polyArea(p: Poly): number {
  let a = 0;
  const n = p.length;
  for (let i = 0; i < n; i += 2) {
    const j = (i + 2) % n;
    a += p[i] * p[j + 1] - p[j] * p[i + 1];
  }
  return a / 2;
}

function centroid(p: Poly): [number, number] {
  const n = p.length;
  let a = 0;
  let x = 0;
  let y = 0;
  for (let i = 0; i < n; i += 2) {
    const j = (i + 2) % n;
    const c = p[i] * p[j + 1] - p[j] * p[i + 1];
    a += c;
    x += (p[i] + p[j]) * c;
    y += (p[i + 1] + p[j + 1]) * c;
  }
  if (Math.abs(a) < 1e-9) {
    let sx = 0;
    let sy = 0;
    for (let i = 0; i < n; i += 2) {
      sx += p[i];
      sy += p[i + 1];
    }
    return [sx / (n / 2), sy / (n / 2)];
  }
  return [x / (3 * a), y / (3 * a)];
}

/** Keeps the part of a convex polygon where (x - p) . n <= d. */
function clip(p: Poly, px: number, py: number, nx: number, ny: number, d: number): Poly {
  const out: number[] = [];
  const n = p.length;
  for (let i = 0; i < n; i += 2) {
    const j = (i + 2) % n;
    const ax = p[i];
    const ay = p[i + 1];
    const bx = p[j];
    const by = p[j + 1];
    const da = (ax - px) * nx + (ay - py) * ny - d;
    const db = (bx - px) * nx + (by - py) * ny - d;
    if (da <= 0) out.push(ax, ay);
    if (da <= 0 !== db <= 0) {
      const t = da / (da - db);
      out.push(ax + (bx - ax) * t, ay + (by - ay) * t);
    }
  }
  return out;
}

/** clip() that also carries a label per edge (edge i runs from vertex i to i + 1). */
function clipL(p: Poly, lab: number[], px: number, py: number, nx: number, ny: number, newLab: number): [Poly, number[]] {
  const out: number[] = [];
  const ol: number[] = [];
  const n = p.length;
  for (let i = 0; i < n; i += 2) {
    const j = (i + 2) % n;
    const ax = p[i];
    const ay = p[i + 1];
    const bx = p[j];
    const by = p[j + 1];
    const da = (ax - px) * nx + (ay - py) * ny;
    const db = (bx - px) * nx + (by - py) * ny;
    const L = lab[i >> 1];
    if (da <= 0) {
      out.push(ax, ay);
      ol.push(L);
    }
    if (da <= 0 !== db <= 0) {
      const t = da / (da - db);
      out.push(ax + (bx - ax) * t, ay + (by - ay) * t);
      ol.push(da <= 0 ? newLab : L);
    }
  }
  return [out, ol];
}

/** Insets a convex polygon by a distance per edge (a number = every edge). null when it vanishes. */
function inset(p: Poly, d: number | number[]): Poly | null {
  const A = polyArea(p);
  const n = p.length;
  let q = p;
  for (let i = 0; i < n; i += 2) {
    const j = (i + 2) % n;
    const dist = typeof d === 'number' ? d : d[i >> 1];
    if (dist <= 0) continue;
    const tx = p[j] - p[i];
    const ty = p[j + 1] - p[i + 1];
    const len = Math.sqrt(tx * tx + ty * ty);
    if (len < 1e-9) continue;
    const nix = A > 0 ? -ty / len : ty / len;
    const niy = A > 0 ? tx / len : -tx / len;
    q = clip(q, p[i], p[i + 1], -nix, -niy, -dist);
    if (q.length < 6) return null;
  }
  return q.length >= 6 ? q : null;
}

function scaleAbout(p: Poly, cx: number, cy: number, k: number): Poly {
  const out = new Array<number>(p.length);
  for (let i = 0; i < p.length; i += 2) {
    out[i] = cx + (p[i] - cx) * k;
    out[i + 1] = cy + (p[i + 1] - cy) * k;
  }
  return out;
}

function pointInConvex(p: Poly, x: number, y: number): boolean {
  const n = p.length;
  let sign = 0;
  for (let i = 0; i < n; i += 2) {
    const j = (i + 2) % n;
    const c = (p[j] - p[i]) * (y - p[i + 1]) - (p[j + 1] - p[i + 1]) * (x - p[i]);
    if (c !== 0) {
      const s = c > 0 ? 1 : -1;
      if (sign === 0) sign = s;
      else if (s !== sign) return false;
    }
  }
  return true;
}

function segDist2(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = ax + dx * t - px;
  const ey = ay + dy * t - py;
  return ex * ex + ey * ey;
}

function segsCross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): boolean {
  const d1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  const d3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  return d1 > 0 !== d2 > 0 && d3 > 0 !== d4 > 0;
}

/** Distance from a convex polygon to a segment (0 when they touch). */
function segPolyDist(p: Poly, ax: number, ay: number, bx: number, by: number): number {
  if (pointInConvex(p, ax, ay) || pointInConvex(p, bx, by)) return 0;
  const n = p.length;
  let best = Infinity;
  for (let i = 0; i < n; i += 2) {
    const j = (i + 2) % n;
    if (segsCross(p[i], p[i + 1], p[j], p[j + 1], ax, ay, bx, by)) return 0;
    best = Math.min(best, segDist2(p[i], p[i + 1], ax, ay, bx, by), segDist2(ax, ay, p[i], p[i + 1], p[j], p[j + 1]), segDist2(bx, by, p[i], p[i + 1], p[j], p[j + 1]));
  }
  return Math.sqrt(best);
}

function polylineLength(pts: number[]): number {
  let L = 0;
  for (let i = 2; i < pts.length; i += 2) L += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
  return L;
}

/** Point and direction at arc length s along an open polyline. */
function alongPolyline(pts: number[], s: number): [number, number, number, number] {
  let acc = 0;
  for (let i = 2; i < pts.length; i += 2) {
    const dx = pts[i] - pts[i - 2];
    const dy = pts[i + 1] - pts[i - 1];
    const l = Math.sqrt(dx * dx + dy * dy);
    if (acc + l >= s || i === pts.length - 2) {
      const t = l > 0 ? Math.min(1, Math.max(0, (s - acc) / l)) : 0;
      return [pts[i - 2] + dx * t, pts[i - 1] + dy * t, dx, dy];
    }
    acc += l;
  }
  return [pts[0], pts[1], 1, 0];
}

/** Closed Douglas-Peucker (flat in, flat out). */
function simplifyClosed(p: Poly, eps: number): Poly {
  const n = p.length >> 1;
  if (n <= 4) return p;
  let far = 0;
  let fd = -1;
  for (let i = 1; i < n; i++) {
    const d = (p[2 * i] - p[0]) ** 2 + (p[2 * i + 1] - p[1]) ** 2;
    if (d > fd) {
      fd = d;
      far = i;
    }
  }
  const keep = new Uint8Array(n + 1);
  keep[0] = keep[far] = keep[n] = 1;
  const px = (i: number) => p[2 * (i % n)];
  const py = (i: number) => p[2 * (i % n) + 1];
  const stack: number[] = [0, far, far, n];
  const e2 = eps * eps;
  while (stack.length) {
    const b = stack.pop()!;
    const a = stack.pop()!;
    let md = -1;
    let mi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = segDist2(px(i), py(i), px(a), py(a), px(b), py(b));
      if (d > md) {
        md = d;
        mi = i;
      }
    }
    if (mi >= 0 && md > e2) {
      keep[mi] = 1;
      stack.push(a, mi, mi, b);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(p[2 * i], p[2 * i + 1]);
  return out.length >= 6 ? out : p;
}

function chaikinClosed(p: Poly): Poly {
  const out: number[] = [];
  const n = p.length;
  for (let i = 0; i < n; i += 2) {
    const j = (i + 2) % n;
    out.push(p[i] * 0.75 + p[j] * 0.25, p[i + 1] * 0.75 + p[j + 1] * 0.25, p[i] * 0.25 + p[j] * 0.75, p[i + 1] * 0.25 + p[j + 1] * 0.75);
  }
  return out;
}

/** The largest outer boundary loop of a binary mask, in grid units (cell corners). */
function traceMask(mask: Uint8Array, gw: number, gh: number): Poly | null {
  const VW = gw + 1;
  const sx: number[] = [];
  const sy: number[] = [];
  const ex: number[] = [];
  const ey: number[] = [];
  const out1 = new Int32Array(VW * (gh + 1)).fill(-1);
  const out2 = new Int32Array(VW * (gh + 1)).fill(-1);
  const add = (ax: number, ay: number, bx: number, by: number) => {
    const e = sx.length;
    sx.push(ax);
    sy.push(ay);
    ex.push(bx);
    ey.push(by);
    const v = ay * VW + ax;
    if (out1[v] < 0) out1[v] = e;
    else out2[v] = e;
  };
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < gw && y < gh && mask[y * gw + x] === 1;
  for (let y = 0; y < gh; y++)
    for (let x = 0; x < gw; x++) {
      if (!mask[y * gw + x]) continue;
      if (!at(x, y - 1)) add(x, y, x + 1, y);
      if (!at(x + 1, y)) add(x + 1, y, x + 1, y + 1);
      if (!at(x, y + 1)) add(x + 1, y + 1, x, y + 1);
      if (!at(x - 1, y)) add(x, y + 1, x, y);
    }
  const E = sx.length;
  if (!E) return null;
  const used = new Uint8Array(E);
  let best: Poly | null = null;
  let bestA = 0;
  for (let e0 = 0; e0 < E; e0++) {
    if (used[e0]) continue;
    const pts: number[] = [];
    let cur = e0;
    for (;;) {
      used[cur] = 1;
      pts.push(sx[cur], sy[cur]);
      const v = ey[cur] * VW + ex[cur];
      const a = out1[v];
      const b = out2[v];
      const ca = a >= 0 && !used[a];
      const cb = b >= 0 && !used[b];
      if (!ca && !cb) break;
      let nxt = ca ? a : b;
      if (ca && cb) {
        const dx = ex[cur] - sx[cur];
        const dy = ey[cur] - sy[cur];
        const cross = (e: number) => dx * (ey[e] - sy[e]) - dy * (ex[e] - sx[e]);
        nxt = cross(a) >= cross(b) ? a : b;
      }
      cur = nxt;
    }
    // drop collinear corners
    const m = pts.length >> 1;
    const clean: number[] = [];
    for (let i = 0; i < m; i++) {
      const pi = (i + m - 1) % m;
      const ni = (i + 1) % m;
      const c = (pts[2 * i] - pts[2 * pi]) * (pts[2 * ni + 1] - pts[2 * i + 1]) - (pts[2 * i + 1] - pts[2 * pi + 1]) * (pts[2 * ni] - pts[2 * i]);
      if (c !== 0) clean.push(pts[2 * i], pts[2 * i + 1]);
    }
    if (clean.length < 6) continue;
    const A = polyArea(clean);
    if (A > bestA) {
      bestA = A;
      best = clean;
    }
  }
  return best;
}

/** Arc lengths of a closed loop's vertices (and the total at index n). */
function loopArcs(loop: Poly): number[] {
  const n = loop.length >> 1;
  const s = [0];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    s.push(s[i] + Math.hypot(loop[2 * j] - loop[2 * i], loop[2 * j + 1] - loop[2 * i + 1]));
  }
  return s;
}

function loopPointAt(loop: Poly, arcs: number[], s: number): [number, number] {
  const n = loop.length >> 1;
  const L = arcs[n];
  s = ((s % L) + L) % L;
  let i = 0;
  while (i < n - 1 && arcs[i + 1] < s) i++;
  const j = (i + 1) % n;
  const l = arcs[i + 1] - arcs[i];
  const t = l > 0 ? (s - arcs[i]) / l : 0;
  return [loop[2 * i] + (loop[2 * j] - loop[2 * i]) * t, loop[2 * i + 1] + (loop[2 * j + 1] - loop[2 * i + 1]) * t];
}

/** The loop with arc-length intervals removed (intervals may wrap), as open polylines. */
function cutLoop(loop: Poly, arcs: number[], cuts: [number, number][]): number[][] {
  const n = loop.length >> 1;
  const L = arcs[n];
  if (!cuts.length) return [[...loop, loop[0], loop[1]]];
  const iv: [number, number][] = [];
  for (const [a0, b0] of cuts) {
    if (b0 - a0 >= L) return [];
    const a = ((a0 % L) + L) % L;
    const b = a + (b0 - a0);
    if (b > L) {
      iv.push([a, L], [0, b - L]);
    } else iv.push([a, b]);
  }
  iv.sort((p, q) => p[0] - q[0]);
  const merged: [number, number][] = [];
  for (const c of iv) {
    const last = merged[merged.length - 1];
    if (last && c[0] <= last[1]) last[1] = Math.max(last[1], c[1]);
    else merged.push([c[0], c[1]]);
  }
  const keeps: [number, number][] = [];
  for (let i = 0; i < merged.length; i++) {
    const a = merged[i][1];
    const b = i + 1 < merged.length ? merged[i + 1][0] : merged[0][0] + L;
    if (b - a > 1e-6) keeps.push([a, b]);
  }
  const out: number[][] = [];
  for (const [a, b] of keeps) {
    const pts: number[] = [...loopPointAt(loop, arcs, a)];
    for (let k = 0; k < 2 * n; k++) {
      const vi = k % n;
      const s = arcs[vi] + (k >= n ? L : 0);
      if (s > a && s < b) pts.push(loop[2 * vi], loop[2 * vi + 1]);
    }
    pts.push(...loopPointAt(loop, arcs, b));
    if (pts.length >= 4) out.push(pts);
  }
  return out;
}

class Heap {
  private k: number[] = [];
  private v: number[] = [];
  get size(): number {
    return this.k.length;
  }
  push(key: number, val: number): void {
    const k = this.k;
    const v = this.v;
    let i = k.length;
    k.push(key);
    v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p];
      v[i] = v[p];
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }
  pop(): number {
    const k = this.k;
    const v = this.v;
    const top = v[0];
    const lk = k.pop()!;
    const lv = v.pop()!;
    const n = k.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= lk) break;
        k[i] = k[c];
        v[i] = v[c];
        i = c;
      }
      k[i] = lk;
      v[i] = lv;
    }
    return top;
  }
}

// --------------------------------------------------------------------------- the generator

interface Cell {
  sx: number;
  sy: number;
  poly: Poly;
  nb: number[];
  vid: number[];
  cx: number;
  cy: number;
  area: number;
  inner: boolean;
}

export function buildCity(input: CityInput, settings: CitySettings): CityResult {
  const S = settings;
  const seed = S.seed >>> 0;
  const W = input.width;
  const H = input.height;
  const mpp = input.mPerPx > 0 ? input.mPerPx : 1;
  const si = SIZE_INDEX[S.size];
  const want = new Set<DistrictKind>(S.districts);
  const wantOutside = want.has('outside');
  const rnd = (a: number, b: number, salt: number) => hash3(a | 0, b | 0, (seed ^ Math.imul(salt, 0x2545f491)) | 0) / 4294967296;

  // ---- water: the input grid with the rivers stamped in (a writer may pass either)
  let wg: { w: number; h: number; cw: number; ch: number; data: Uint8Array } | null = null;
  {
    const rivers = input.rivers.filter((r) => r.points.length >= 4);
    if (input.water || rivers.length) {
      let w: number;
      let h: number;
      let data: Uint8Array;
      if (input.water) {
        w = input.water.w;
        h = input.water.h;
        data = new Uint8Array(w * h);
        for (let i = 0; i < data.length; i++) data[i] = input.water.data[i] ? 1 : 0;
      } else {
        const cell = Math.max(2, Math.min(W, H) / 512);
        w = Math.ceil(W / cell);
        h = Math.ceil(H / cell);
        data = new Uint8Array(w * h);
      }
      const cw = W / w;
      const ch = H / h;
      for (const r of rivers) {
        const rad = r.width / 2 + 0.35 * Math.max(cw, ch);
        for (let i = 2; i < r.points.length; i += 2) {
          const ax = r.points[i - 2];
          const ay = r.points[i - 1];
          const bx = r.points[i];
          const by = r.points[i + 1];
          const x0 = Math.max(0, Math.floor((Math.min(ax, bx) - rad) / cw));
          const x1 = Math.min(w - 1, Math.floor((Math.max(ax, bx) + rad) / cw));
          const y0 = Math.max(0, Math.floor((Math.min(ay, by) - rad) / ch));
          const y1 = Math.min(h - 1, Math.floor((Math.max(ay, by) + rad) / ch));
          for (let y = y0; y <= y1; y++)
            for (let x = x0; x <= x1; x++) if (segDist2((x + 0.5) * cw, (y + 0.5) * ch, ax, ay, bx, by) <= rad * rad) data[y * w + x] = 1;
        }
      }
      wg = { w, h, cw, ch, data };
    }
  }
  const wet = (x: number, y: number): boolean => {
    if (!wg || x < 0 || y < 0 || x >= W || y >= H) return false;
    const gx = Math.min(wg.w - 1, Math.floor(x / wg.cw));
    const gy = Math.min(wg.h - 1, Math.floor(y / wg.ch));
    return wg.data[gy * wg.w + gx] === 1;
  };
  /** Nearest grid cell centre that is (or is not) water, within maxDist. */
  const nearestWhere = (x: number, y: number, maxDist: number, water: boolean): [number, number] | null => {
    if (!wg) return water ? null : [x, y];
    const g = wg;
    const gx = Math.min(g.w - 1, Math.max(0, Math.floor(x / g.cw)));
    const gy = Math.min(g.h - 1, Math.max(0, Math.floor(y / g.ch)));
    const step = Math.min(g.cw, g.ch);
    const maxRing = Math.ceil(maxDist / step);
    let best: [number, number] | null = null;
    let bd = Infinity;
    for (let ring = 0; ring <= maxRing; ring++) {
      if (best && (ring - 1) * step > Math.sqrt(bd)) break;
      for (let yy = gy - ring; yy <= gy + ring; yy++) {
        if (yy < 0 || yy >= g.h) continue;
        const edge = yy === gy - ring || yy === gy + ring;
        for (let xx = gx - ring; xx <= gx + ring; xx += edge ? 1 : 2 * ring || 1) {
          if (xx < 0 || xx >= g.w) continue;
          if ((g.data[yy * g.w + xx] === 1) !== water) continue;
          const px = (xx + 0.5) * g.cw;
          const py = (yy + 0.5) * g.ch;
          const d = (px - x) ** 2 + (py - y) ** 2;
          if (d < bd) {
            bd = d;
            best = [px, py];
          }
        }
      }
    }
    return best && Math.sqrt(bd) <= maxDist ? best : null;
  };

  // ---- centre and radius
  const Rwant = SIZE_RADIUS_M[S.size] / mpp;
  let R = Math.min(Rwant, 0.44 * Math.min(W, H));
  let cx = W / 2;
  let cy = H / 2;
  if (wg) {
    const nw = nearestWhere(cx, cy, 2.2 * R, true);
    const front = S.site === 'river' ? 0.12 * R : S.site === 'coast' || S.site === 'lake' ? 0.35 * R : null;
    if (nw && front !== null) {
      const d = Math.hypot(nw[0] - cx, nw[1] - cy);
      if (d > front) {
        cx += ((nw[0] - cx) / d) * (d - front);
        cy += ((nw[1] - cy) / d) * (d - front);
      }
    }
  }
  const clampC = () => {
    cx = R * 1.02 > W / 2 ? W / 2 : Math.min(W - R * 1.02, Math.max(R * 1.02, cx));
    cy = R * 1.02 > H / 2 ? H / 2 : Math.min(H - R * 1.02, Math.max(R * 1.02, cy));
  };
  clampC();
  if (wet(cx, cy)) {
    const nd = nearestWhere(cx, cy, Math.max(W, H), false);
    if (nd) [cx, cy] = nd;
  }
  R = Math.max(8, Math.min(R, cx / 1.02, (W - cx) / 1.02, cy / 1.02, (H - cy) / 1.02));
  const target = Math.min(HARD_CAP, Math.round(SIZE_BUILDINGS[S.size] * Math.min(1, Math.max(0.5, (R / Rwant) ** 2))));

  const mainW = Math.max(1.5, 8 / mpp);
  const streetW = Math.max(1, 5 / mpp);
  const laneW = Math.max(0.8, 3 / mpp);
  const gap = Math.max(0.4, (0.6 + (1 - S.density) * 1.6) / mpp);

  // ---- road / gate bearings
  const walled = S.defences !== 'none' && si >= 1;
  const dryBearing = (b: number): number => {
    for (let k = 0; k <= 36; k++) {
      const off = k === 0 ? 0 : (k % 2 ? 1 : -1) * 5 * Math.ceil(k / 2);
      const bb = normDeg(b + off);
      const [dx, dy] = dirOf(bb);
      if (!wet(cx + dx * R * 0.95, cy + dy * R * 0.95) && !wet(cx + dx * R * 1.15, cy + dy * R * 1.15) && !wet(cx + dx * R * 0.7, cy + dy * R * 0.7)) return bb;
    }
    return normDeg(b);
  };
  const nGates = S.gates > 0 ? S.gates : input.roads.length ? Math.min(8, input.roads.length) : [2, 2, 3, 4, 4][si] + (si === 4 && rnd(1, 2, 3) < 0.5 ? 1 : 0);
  const bearings: number[] = input.roads.slice(0, nGates).map(normDeg);
  while (bearings.length < nGates) {
    if (!bearings.length) {
      bearings.push(rnd(5, 7, 11) * 360);
      continue;
    }
    const sorted = [...bearings].sort((a, b) => a - b);
    let bg = -1;
    let ba = 0;
    for (let i = 0; i < sorted.length; i++) {
      const a = sorted[i];
      const b = i + 1 < sorted.length ? sorted[i + 1] : sorted[0] + 360;
      if (b - a > bg) {
        bg = b - a;
        ba = a;
      }
    }
    bearings.push(normDeg(ba + bg / 2 + (rnd(bearings.length, 9, 13) - 0.5) * bg * 0.2));
  }
  for (let i = 0; i < bearings.length; i++) bearings[i] = dryBearing(bearings[i]);

  // main axis: the river near the centre, else the first road
  let axisDeg = bearings[0];
  if (S.site === 'river' && input.rivers.length) {
    let bd = Infinity;
    for (const r of input.rivers)
      for (let i = 2; i < r.points.length; i += 2) {
        const d = segDist2(cx, cy, r.points[i - 2], r.points[i - 1], r.points[i], r.points[i + 1]);
        if (d < bd) {
          bd = d;
          axisDeg = bearingOf(r.points[i] - r.points[i - 2], r.points[i + 1] - r.points[i - 1]);
        }
      }
  }

  // ---- seeds
  const nInner = Math.min(900, Math.max(5, Math.round(target / WARD_BUILDINGS[si])));
  const s = R * Math.sqrt(PI / nInner);
  const Rout = Math.max(wantOutside ? 1.6 * R : 1.3 * R, R + 2.5 * s);
  const seedX: number[] = [];
  const seedY: number[] = [];
  const seedIn: boolean[] = [];
  const addSeed = (x: number, y: number, inner: boolean) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    seedX.push(x);
    seedY.push(y);
    seedIn.push(inner);
  };
  const outerAnnulus = (from: number, so: number) => {
    const m = Math.max(0, Math.round((PI * (Rout * Rout - from * from)) / (so * so)));
    for (let j = 0; j < m; j++) {
      const rr = Math.sqrt(from * from + ((Rout * Rout - from * from) * (j + 0.5)) / m);
      const a = j * 0.381966011 + 0.13;
      const jx = (rnd(j, 1, 21) - 0.5) * 0.5 * so;
      const jy = (rnd(j, 2, 21) - 0.5) * 0.5 * so;
      addSeed(cx + rr * cosT(a) + jx, cy + rr * sinT(a) + jy, false);
    }
  };
  const downhill = input.downhillDeg ?? (input.coastFacingDeg !== undefined ? input.coastFacingDeg : 180);
  if (S.layout === 'grid' || S.layout === 'terraced') {
    const grid = S.layout === 'grid';
    const [ux, uy] = grid ? dirOf(axisDeg) : dirOf(downhill + 90);
    const vx = -uy;
    const vy = ux;
    const su = grid ? s * 1.35 : s * 2.2;
    const sv = grid ? s / 1.35 : s * 0.62;
    const nj = Math.ceil(Rout / sv) + 1;
    const ni = Math.ceil(Rout / su) + 1;
    for (let j = -nj; j <= nj; j++)
      for (let i = -ni; i <= ni; i++) {
        const off = grid ? 0 : (j & 1 ? 0.5 : 0) + (rnd(j, 0, 31) - 0.5) * 0.4;
        const a = (i + off) * su + (rnd(i, j, 32) - 0.5) * 0.08 * s;
        const b = j * sv + (rnd(i, j, 33) - 0.5) * 0.08 * s;
        const x = cx + ux * a + vx * b;
        const y = cy + uy * a + vy * b;
        const d = Math.hypot(x - cx, y - cy);
        if (d < R * (1 + 0.08 * (rnd(i, j, 34) - 0.5))) addSeed(x, y, true);
        else if (d < Rout) addSeed(x, y, false);
      }
  } else if (S.layout === 'radial') {
    addSeed(cx, cy, true);
    for (let k = 1; ; k++) {
      const rk = k * 0.9 * s;
      if (rk > Rout) break;
      let nk = 6;
      while (nk * 2 <= 6 * k) nk *= 2;
      const off = (k % 2) * 0.5 + (rnd(k, 0, 41) - 0.5) * 0.1;
      for (let i = 0; i < nk; i++) {
        const a = (i + off) / nk;
        const rr = rk + (rnd(k, i, 42) - 0.5) * 0.1 * s;
        addSeed(cx + rr * cosT(a), cy + rr * sinT(a), rk < R);
      }
    }
  } else {
    for (let i = 0; i < nInner; i++) {
      const t = (i + 0.5) / nInner;
      const st = Math.sqrt(t);
      const r = R * st * (0.7 + 0.3 * st);
      const a = i * 0.381966011;
      const jit = 0.25 * s * (0.6 + 0.4 * st);
      addSeed(cx + r * cosT(a) + (rnd(i, 1, 51) - 0.5) * jit, cy + r * sinT(a) + (rnd(i, 2, 51) - 0.5) * jit, true);
    }
    outerAnnulus(R + 0.3 * s, wantOutside ? 1.5 * s : 1.1 * s);
  }
  const N = seedX.length;

  // ---- cells: half-plane clipping against nearby seeds (bucket grid)
  const bs = s;
  const bx0 = cx - Rout - 2 * s;
  const by0 = cy - Rout - 2 * s;
  const BW = Math.ceil((2 * Rout + 4 * s) / bs) + 1;
  const bucket: number[][] = Array.from({ length: BW * BW }, () => []);
  const bIdx = (x: number, y: number) => [Math.min(BW - 1, Math.max(0, Math.floor((x - bx0) / bs))), Math.min(BW - 1, Math.max(0, Math.floor((y - by0) / bs)))];
  for (let i = 0; i < N; i++) {
    const [bxi, byi] = bIdx(seedX[i], seedY[i]);
    bucket[byi * BW + bxi].push(i);
  }
  const near = (i: number, rb: number): number[] => {
    const [bxi, byi] = bIdx(seedX[i], seedY[i]);
    const out: number[] = [];
    for (let y = Math.max(0, byi - rb); y <= Math.min(BW - 1, byi + rb); y++)
      for (let x = Math.max(0, bxi - rb); x <= Math.min(BW - 1, bxi + rb); x++) for (const j of bucket[y * BW + x]) if (j !== i) out.push(j);
    return out;
  };
  const cells: Cell[] = [];
  for (let i = 0; i < N; i++) {
    const x = seedX[i];
    const y = seedY[i];
    let cand = near(i, 2);
    let dn = Infinity;
    for (const j of cand) dn = Math.min(dn, Math.hypot(seedX[j] - x, seedY[j] - y));
    if (!Number.isFinite(dn)) dn = s;
    const boundR = Math.max(0.5 * s, 2.8 * dn);
    cand = near(i, Math.ceil((2 * boundR) / bs));
    const dist = cand.map((j) => (seedX[j] - x) ** 2 + (seedY[j] - y) ** 2);
    const order = cand.map((_, k) => k).sort((a, b) => dist[a] - dist[b] || cand[a] - cand[b]);
    let poly: Poly = [];
    let lab: number[] = [];
    for (let k = 0; k < 8; k++) {
      const a = (k + 0.5) / 8;
      poly.push(x + boundR * cosT(a), y + boundR * sinT(a));
      lab.push(-1);
    }
    [poly, lab] = clipL(poly, lab, 0, 0, -1, 0, -1);
    [poly, lab] = clipL(poly, lab, 0, 0, 0, -1, -1);
    [poly, lab] = clipL(poly, lab, W, 0, 1, 0, -1);
    [poly, lab] = clipL(poly, lab, 0, H, 0, 1, -1);
    for (const k of order) {
      if (poly.length < 6) break;
      let maxV = 0;
      for (let v = 0; v < poly.length; v += 2) maxV = Math.max(maxV, (poly[v] - x) ** 2 + (poly[v + 1] - y) ** 2);
      if (dist[k] / 4 > maxV) break;
      const j = cand[k];
      [poly, lab] = clipL(poly, lab, (x + seedX[j]) / 2, (y + seedY[j]) / 2, seedX[j] - x, seedY[j] - y, j);
    }
    const [ccx, ccy] = poly.length >= 6 ? centroid(poly) : [x, y];
    cells.push({ sx: x, sy: y, poly, nb: lab, vid: [], cx: ccx, cy: ccy, area: poly.length >= 6 ? Math.abs(polyArea(poly)) : 0, inner: seedIn[i] });
  }

  // ---- weld vertices
  const vx: number[] = [];
  const vy: number[] = [];
  const weldMap = new Map<number, number[]>();
  const weld = (x: number, y: number): number => {
    const kx = Math.round(x * 2);
    const ky = Math.round(y * 2);
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const l = weldMap.get((kx + dx) * 65536 + ky + dy);
        if (l) for (const v of l) if (Math.abs(vx[v] - x) < 0.35 && Math.abs(vy[v] - y) < 0.35) return v;
      }
    const id = vx.length;
    vx.push(x);
    vy.push(y);
    const key = kx * 65536 + ky;
    const l = weldMap.get(key);
    if (l) l.push(id);
    else weldMap.set(key, [id]);
    return id;
  };
  for (const c of cells) for (let v = 0; v < c.poly.length; v += 2) c.vid.push(weld(c.poly[v], c.poly[v + 1]));
  const NV = vx.length;

  // ---- roles: 1 = an inner ward with buildings, 2 = an outside ward in use, 0 = nothing
  const role = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const c = cells[i];
    if (c.poly.length < 6) continue;
    // keep a ward whose centre is dry or which is mostly dry (a river cutting one corner)
    if (wet(c.cx, c.cy)) {
      let dry = 0;
      let all = 0;
      for (let v = 0; v < c.poly.length; v += 2) {
        all += 2;
        if (!wet(c.poly[v], c.poly[v + 1])) dry++;
        if (!wet((c.poly[v] + c.cx) / 2, (c.poly[v + 1] + c.cy) / 2)) dry++;
      }
      if (dry < all * 0.45) continue;
    }
    if (c.inner) role[i] = 1;
    else if (wantOutside && Math.hypot(c.cx - cx, c.cy - cy) < Rout * 0.98) role[i] = 2;
  }
  const kind = new Int8Array(N).fill(-1);
  const touchesWater = (i: number): boolean => {
    const p = cells[i].poly;
    for (let v = 0; v < p.length; v += 2) {
      const j = (v + 2) % p.length;
      if (wet(p[v], p[v + 1]) || wet((p[v] + p[j]) / 2, (p[v + 1] + p[j + 1]) / 2)) return true;
    }
    return false;
  };
  /** The list sorted with the wards that touch no water first (stable). */
  const dryFirst = (list: number[]) => [...list.filter((i) => !touchesWater(i)), ...list.filter((i) => touchesWater(i))];
  const keptInner = () => {
    const l: number[] = [];
    for (let i = 0; i < N; i++) if (role[i] === 1) l.push(i);
    return l;
  };
  const inners = keptInner();

  // ---- ward raster (shared by the wall and the district outlines)
  const rc = Math.max(0.5, R / 90);
  const gx0 = Math.max(0, cx - Rout * 1.05);
  const gy0 = Math.max(0, cy - Rout * 1.05);
  const GW = Math.max(1, Math.ceil((Math.min(W, cx + Rout * 1.05) - gx0) / rc));
  const GH = Math.max(1, Math.ceil((Math.min(H, cy + Rout * 1.05) - gy0) / rc));
  const wardGrid = new Int32Array(GW * GH).fill(-1);
  const wetGrid = new Uint8Array(GW * GH);
  for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) wetGrid[y * GW + x] = wet(gx0 + (x + 0.5) * rc, gy0 + (y + 0.5) * rc) ? 1 : 0;
  const cellBox: number[][] = [];
  for (let i = 0; i < N; i++) {
    const c = cells[i];
    if (c.poly.length < 6 || (!c.inner && role[i] !== 2)) {
      cellBox.push([0, 0, -1, -1]);
      continue;
    }
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let v = 0; v < c.poly.length; v += 2) {
      x0 = Math.min(x0, c.poly[v]);
      x1 = Math.max(x1, c.poly[v]);
      y0 = Math.min(y0, c.poly[v + 1]);
      y1 = Math.max(y1, c.poly[v + 1]);
    }
    const ix0 = Math.max(0, Math.floor((x0 - gx0) / rc));
    const ix1 = Math.min(GW - 1, Math.floor((x1 - gx0) / rc));
    const iy0 = Math.max(0, Math.floor((y0 - gy0) / rc));
    const iy1 = Math.min(GH - 1, Math.floor((y1 - gy0) / rc));
    cellBox.push([ix0, iy0, ix1, iy1]);
    for (let y = iy0; y <= iy1; y++) for (let x = ix0; x <= ix1; x++) if (pointInConvex(c.poly, gx0 + (x + 0.5) * rc, gy0 + (y + 0.5) * rc)) wardGrid[y * GW + x] = i;
  }
  const outlineOf = (member: (cell: number) => boolean, box: number[], skipWet: boolean, smooth: boolean): Poly | null => {
    const [ix0, iy0, ix1, iy1] = box;
    const gw = ix1 - ix0 + 1;
    const gh = iy1 - iy0 + 1;
    if (gw <= 0 || gh <= 0) return null;
    const mask = new Uint8Array(gw * gh);
    for (let y = 0; y < gh; y++)
      for (let x = 0; x < gw; x++) {
        const gi = (iy0 + y) * GW + ix0 + x;
        const id = wardGrid[gi];
        if (id >= 0 && member(id) && !(skipWet && wetGrid[gi])) mask[y * gw + x] = 1;
      }
    const loop = traceMask(mask, gw, gh);
    if (!loop) return null;
    for (let i = 0; i < loop.length; i += 2) {
      loop[i] = gx0 + (ix0 + loop[i]) * rc;
      loop[i + 1] = gy0 + (iy0 + loop[i + 1]) * rc;
    }
    const simple = simplifyClosed(loop, rc * (smooth ? 1.6 : 1.2));
    return smooth ? chaikinClosed(simple) : simple;
  };
  const boxOf = (ids: number[]): number[] => {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const i of ids) {
      const cb = cellBox[i];
      if (cb[2] < cb[0]) continue;
      b[0] = Math.min(b[0], cb[0]);
      b[1] = Math.min(b[1], cb[1]);
      b[2] = Math.max(b[2], cb[2]);
      b[3] = Math.max(b[3], cb[3]);
    }
    return b[2] < b[0] ? [0, 0, -1, -1] : b;
  };

  // ---- names
  const bag = new NameBag(seed);
  const name = S.name.trim() || cityName(seed, S.site);

  // ---- wall and gates (or the road entries of an open town)
  let wall: CityWall | null = null;
  let wallLoop: Poly | null = null;
  interface Entry {
    x: number;
    y: number;
    bearing: number;
    name: string;
  }
  const entries: Entry[] = [];
  const waterAlong = (b: number): 'river' | 'sea' | null => {
    const [dx, dy] = dirOf(b);
    for (let k = 1; k <= 8; k++) {
      const t = R * (0.85 + k * 0.08);
      if (wet(cx + dx * t, cy + dy * t)) return S.site === 'coast' || S.site === 'lake' ? 'sea' : 'river';
    }
    return null;
  };
  if (walled && inners.length) {
    const allInner: number[] = [];
    for (let i = 0; i < N; i++) if (cells[i].inner && cells[i].poly.length >= 6) allInner.push(i);
    const loop = outlineOf((id) => cells[id].inner, boxOf(allInner), false, true);
    if (loop) {
      const n = loop.length >> 1;
      const pulled = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        let x = loop[2 * i];
        let y = loop[2 * i + 1];
        if (!wet(x, y)) continue;
        // in to the nearest shore (never along the water towards the centre); the cut below
        // leaves the stretch in the water undrawn
        const shore = nearestWhere(x, y, R * 0.3, false);
        if (shore) {
          x = shore[0];
          y = shore[1];
        }
        loop[2 * i] = x;
        loop[2 * i + 1] = y;
        pulled[i] = 1;
      }
      wallLoop = loop;
      const arcs = loopArcs(loop);
      const cuts: [number, number][] = [];
      const step = rc * 0.5;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        if (pulled[i] && pulled[j]) {
          cuts.push([arcs[i], arcs[i + 1]]);
          continue;
        }
        const l = arcs[i + 1] - arcs[i];
        const m = Math.max(1, Math.ceil(l / step));
        for (let k = 0; k < m; k++) {
          const t = (k + 0.5) / m;
          if (wet(loop[2 * i] + (loop[2 * j] - loop[2 * i]) * t, loop[2 * i + 1] + (loop[2 * j + 1] - loop[2 * i + 1]) * t)) cuts.push([arcs[i] + (l * k) / m, arcs[i] + (l * (k + 1)) / m]);
        }
      }
      const gates: CityWallGate[] = [];
      const half = mainW * 0.8 + 1;
      for (let g = 0; g < bearings.length; g++) {
        const b = bearings[g];
        const [dx, dy] = dirOf(b);
        let bestT = -1;
        let bestS = 0;
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          const ex = loop[2 * j] - loop[2 * i];
          const ey = loop[2 * j + 1] - loop[2 * i + 1];
          const den = dx * ey - dy * ex;
          if (Math.abs(den) < 1e-12) continue;
          const wx = loop[2 * i] - cx;
          const wy = loop[2 * i + 1] - cy;
          const t = (wx * ey - wy * ex) / den;
          const u = (wx * dy - wy * dx) / den;
          if (t > 0 && u >= 0 && u <= 1 && t > bestT) {
            bestT = t;
            bestS = arcs[i] + u * (arcs[i + 1] - arcs[i]);
          }
        }
        if (bestT < 0) {
          bestT = R;
          bestS = 0;
        }
        const x = cx + dx * bestT;
        const y = cy + dy * bestT;
        const gname = bag.gateName(b, g, waterAlong(b), true);
        gates.push({ x, y, bearingDeg: b, name: gname });
        entries.push({ x, y, bearing: b, name: gname });
        cuts.push([bestS - half, bestS + half]);
      }
      const segments = cutLoop(loop, arcs, cuts);
      const towers: { x: number; y: number }[] = [];
      const stone = S.defences !== 'palisade';
      if (stone) {
        const spacing = (40 + 20 * rnd(3, 3, 61)) / mpp;
        for (const seg of segments) {
          const L = polylineLength(seg);
          const k = Math.max(1, Math.round(L / spacing));
          for (let t = 0; t <= k; t++) {
            const [x, y] = alongPolyline(seg, (L * t) / k);
            if (towers.some((o) => (o.x - x) ** 2 + (o.y - y) ** 2 < (spacing * 0.3) ** 2)) continue;
            towers.push({ x, y });
          }
        }
      }
      wall = { kind: stone ? 'stone' : 'palisade', loop, segments, towers, gates };
    }
  }
  if (!entries.length) {
    for (let g = 0; g < bearings.length; g++) {
      const b = bearings[g];
      const [dx, dy] = dirOf(b);
      entries.push({ x: cx + dx * R * 0.98, y: cy + dy * R * 0.98, bearing: b, name: bag.gateName(b, g, waterAlong(b), false) });
    }
  }

  // ---- castle and market
  const byDist = (px: number, py: number, list: number[]) =>
    list.slice().sort((a, b) => (cells[a].cx - px) ** 2 + (cells[a].cy - py) ** 2 - ((cells[b].cx - px) ** 2 + (cells[b].cy - py) ** 2) || a - b);
  const nearestWet = wg ? nearestWhere(cx, cy, 2 * R, true) : null;
  let castleSeed = -1;
  const citadelWanted = S.defences === 'citadel' && si >= 1;
  if (inners.length > 1 && (citadelWanted || (S.layout === 'radial' && si >= 1))) {
    let px = cx;
    let py = cy;
    if (S.layout !== 'radial') {
      let b: number;
      if (input.downhillDeg !== undefined) b = input.downhillDeg + 180;
      else if (nearestWet) b = bearingOf(cx - nearestWet[0], cy - nearestWet[1]);
      else b = normDeg(bearings[0] + 180 + (rnd(4, 4, 71) - 0.5) * 60);
      const [dx, dy] = dirOf(b);
      px = cx + dx * 0.55 * R;
      py = cy + dy * 0.55 * R;
    }
    const nCastle = citadelWanted ? Math.max(1, Math.round(inners.length * 0.045)) : 1;
    const sorted = byDist(px, py, inners);
    castleSeed = S.layout === 'radial' ? sorted[0] : (dryFirst(sorted.slice(0, 3))[0] ?? sorted[0]);
    const round = byDist(cells[castleSeed].cx, cells[castleSeed].cy, inners);
    for (let k = 0; k < nCastle && k < round.length - 1; k++) kind[round[k]] = K_CASTLE;
  }
  const free = () => inners.filter((i) => kind[i] < 0);
  let marketCell = -1;
  {
    let px = cx;
    let py = cy;
    if (castleSeed >= 0 && S.layout === 'radial') {
      const [dx, dy] = dirOf(bearings[0]);
      px += dx * s;
      py += dy * s;
    }
    // the market: the nearest dry ward within reach of the centre, else the nearest
    const near = byDist(px, py, free());
    marketCell = near.slice(0, 4).find((i) => !touchesWater(i)) ?? near[0] ?? -1;
    if (marketCell >= 0) kind[marketCell] = K_MARKET;
    // the market quarter: the wards round the square (shops)
    if (marketCell >= 0) {
      const ring = byDist(cells[marketCell].cx, cells[marketCell].cy, free()).slice(0, Math.round(inners.length * 0.05));
      for (const i of ring) kind[i] = K_MARKET;
    }
  }
  const mcx = marketCell >= 0 ? cells[marketCell].cx : cx;
  const mcy = marketCell >= 0 ? cells[marketCell].cy : cy;

  // ---- main streets: shortest paths along ward edges from each gate to the market
  const adj: number[][] = Array.from({ length: NV }, () => []);
  const adjW: number[][] = Array.from({ length: NV }, () => []);
  for (let i = 0; i < N; i++) {
    const c = cells[i];
    const n = c.vid.length;
    for (let e = 0; e < n; e++) {
      const a = c.vid[e];
      const b = c.vid[(e + 1) % n];
      if (a === b) continue;
      const nb = c.nb[e];
      const ra = c.inner ? 1 : 0;
      const rb = nb >= 0 && cells[nb].inner ? 1 : 0;
      let w = Math.hypot(vx[b] - vx[a], vy[b] - vy[a]) * (ra && rb ? 1 : ra || rb ? 1.3 : 3);
      if (wet((vx[a] + vx[b]) / 2, (vy[a] + vy[b]) / 2)) w *= 10;
      adj[a].push(b);
      adjW[a].push(w);
    }
  }
  const ekey = (a: number, b: number) => (a < b ? a * NV + b : b * NV + a);
  const mainEdges = new Set<number>();
  const isTarget = new Uint8Array(NV);
  if (marketCell >= 0) for (const v of cells[marketCell].vid) isTarget[v] = 1;
  interface Main {
    pts: number[];
    innerFrom: number;
    name: string;
    entry: number;
  }
  const mains: Main[] = [];
  const bridges: { ref: string; points: number[] }[] = [];
  const bridgeRun = (ax: number, ay: number, bx2: number, by2: number) => {
    const dx = bx2 - ax;
    const dy = by2 - ay;
    const l = Math.hypot(dx, dy) || 1;
    const ux = dx / l;
    const uy = dy / l;
    const m = mainW * 0.8;
    const hw = mainW * 0.65;
    const A = [ax - ux * m, ay - uy * m];
    const B = [bx2 + ux * m, by2 + uy * m];
    bridges.push({ ref: `g${bridges.length}`, points: [A[0] - uy * hw, A[1] + ux * hw, B[0] - uy * hw, B[1] + ux * hw, B[0] + uy * hw, B[1] - ux * hw, A[0] + uy * hw, A[1] - ux * hw] });
  };
  const stepW = Math.max(1, Math.min(wg ? Math.min(wg.cw, wg.ch) : rc, rc) * 0.5);
  for (let g = 0; g < entries.length && marketCell >= 0; g++) {
    const en = entries[g];
    const [dx, dy] = dirOf(en.bearing);
    const sx0 = en.x - dx * 0.3 * s;
    const sy0 = en.y - dy * 0.3 * s;
    let start = -1;
    let sd = Infinity;
    for (let v = 0; v < NV; v++) {
      if (!adj[v].length) continue;
      const d = (vx[v] - sx0) ** 2 + (vy[v] - sy0) ** 2;
      if (d < sd) {
        sd = d;
        start = v;
      }
    }
    const path: number[] = [];
    if (start >= 0) {
      const dist = new Float64Array(NV).fill(Infinity);
      const prev = new Int32Array(NV).fill(-1);
      const heap = new Heap();
      dist[start] = 0;
      heap.push(0, start);
      let hit = -1;
      while (heap.size) {
        const v = heap.pop();
        if (isTarget[v]) {
          hit = v;
          break;
        }
        const dv = dist[v];
        const nbs = adj[v];
        const ws = adjW[v];
        for (let k = 0; k < nbs.length; k++) {
          const u = nbs[k];
          const w = mainEdges.has(ekey(v, u)) ? ws[k] * 0.5 : ws[k];
          if (dv + w < dist[u]) {
            dist[u] = dv + w;
            prev[u] = v;
            heap.push(dv + w, u);
          }
        }
      }
      if (hit >= 0) for (let v = hit; v >= 0; v = prev[v]) path.push(v);
      path.reverse();
    }
    for (let k = 1; k < path.length; k++) mainEdges.add(ekey(path[k - 1], path[k]));
    for (const v of path) isTarget[v] = 1;
    // the arriving road: from the gate out to the canvas edge, ending at open water
    const tx = dx > 1e-9 ? (W - en.x) / dx : dx < -1e-9 ? -en.x / dx : Infinity;
    const ty = dy > 1e-9 ? (H - en.y) / dy : dy < -1e-9 ? -en.y / dy : Infinity;
    const tEdge = Math.max(0, Math.min(tx, ty));
    let tEnd = tEdge;
    for (let t = stepW; t < tEdge; t += stepW) {
      if (!wet(en.x + dx * t, en.y + dy * t)) continue;
      let t2 = t;
      while (t2 < tEdge && wet(en.x + dx * t2, en.y + dy * t2)) t2 += stepW;
      if (t2 < tEdge && t2 - t < 0.5 * R) {
        bridgeRun(en.x + dx * (t - stepW), en.y + dy * (t - stepW), en.x + dx * t2, en.y + dy * t2);
        t = t2;
      } else {
        tEnd = t - stepW;
        break;
      }
    }
    const pts: number[] = [];
    if (tEnd > stepW) pts.push(en.x + dx * tEnd, en.y + dy * tEnd);
    const innerFrom = pts.length;
    pts.push(en.x, en.y);
    for (const v of path) pts.push(vx[v], vy[v]);
    // bridges where the street itself crosses water
    for (let k = innerFrom + 2; k < pts.length; k += 2) {
      const ax = pts[k - 2];
      const ay = pts[k - 1];
      const l = Math.hypot(pts[k] - ax, pts[k + 1] - ay);
      const m = Math.max(1, Math.ceil(l / stepW));
      let runA = -1;
      for (let j = 0; j <= m; j++) {
        const t = j / m;
        const w = wet(ax + (pts[k] - ax) * t, ay + (pts[k + 1] - ay) * t);
        if (w && runA < 0) runA = Math.max(0, j - 1);
        if (!w && runA >= 0) {
          const ta = runA / m;
          bridgeRun(ax + (pts[k] - ax) * ta, ay + (pts[k + 1] - ay) * ta, ax + (pts[k] - ax) * t, ay + (pts[k + 1] - ay) * t);
          runA = -1;
        }
      }
      if (runA >= 0) bridgeRun(ax + (pts[k] - ax) * (runA / m), ay + (pts[k + 1] - ay) * (runA / m), pts[k], pts[k + 1]);
    }
    if (pts.length >= 4) mains.push({ pts, innerFrom, name: bag.mainStreetName(g), entry: g });
  }

  // corridor index over the main streets (buildings and fields keep clear of them)
  const mbs = Math.max(mainW * 4, s * 0.5);
  const mainSegs: number[] = [];
  const segBucket = new Map<number, number[]>();
  for (const m of mains)
    for (let k = 2; k < m.pts.length; k += 2) {
      const id = mainSegs.length / 4;
      mainSegs.push(m.pts[k - 2], m.pts[k - 1], m.pts[k], m.pts[k + 1]);
      const x0 = Math.floor(Math.min(m.pts[k - 2], m.pts[k]) / mbs);
      const x1 = Math.floor(Math.max(m.pts[k - 2], m.pts[k]) / mbs);
      const y0 = Math.floor(Math.min(m.pts[k - 1], m.pts[k + 1]) / mbs);
      const y1 = Math.floor(Math.max(m.pts[k - 1], m.pts[k + 1]) / mbs);
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const key = (x + 4096) * 16384 + y + 4096;
          const l = segBucket.get(key);
          if (l) l.push(id);
          else segBucket.set(key, [id]);
        }
    }
  const nearMain = (p: Poly, thr: number): boolean => {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < p.length; i += 2) {
      x0 = Math.min(x0, p[i]);
      x1 = Math.max(x1, p[i]);
      y0 = Math.min(y0, p[i + 1]);
      y1 = Math.max(y1, p[i + 1]);
    }
    const seen = new Set<number>();
    for (let y = Math.floor((y0 - thr) / mbs); y <= Math.floor((y1 + thr) / mbs); y++)
      for (let x = Math.floor((x0 - thr) / mbs); x <= Math.floor((x1 + thr) / mbs); x++) {
        const l = segBucket.get((x + 4096) * 16384 + y + 4096);
        if (!l) continue;
        for (const id of l) {
          if (seen.has(id)) continue;
          seen.add(id);
          if (segPolyDist(p, mainSegs[4 * id], mainSegs[4 * id + 1], mainSegs[4 * id + 2], mainSegs[4 * id + 3]) < thr) return true;
        }
      }
    return false;
  };

  // ---- districts by rule
  const claim = (k: number, px: number, py: number, n: number, ok: (i: number) => boolean = () => true): number[] => {
    if (n <= 0) return [];
    const got = byDist(px, py, free().filter(ok)).slice(0, n);
    for (const i of got) kind[i] = k;
    return got;
  };
  const nI = inners.length;
  let docksCells: number[] = [];
  if (want.has('docks') && wg) {
    const shore = free().filter(touchesWater);
    docksCells = byDist(cx, cy, shore).slice(0, Math.max(shore.length ? 1 : 0, Math.round(nI * 0.12)));
    for (const i of docksCells) kind[i] = K_DOCKS;
  }
  let templeSeed = -1;
  if (want.has('temple')) {
    const [dx, dy] = dirOf(bearings[0] + 150);
    const got = claim(K_TEMPLE, mcx + dx * 0.25 * R, mcy + dy * 0.25 * R, Math.round(nI * 0.06));
    templeSeed = dryFirst(byDist(mcx, mcy, got))[0] ?? -1;
  }
  let nobleX = cx;
  let nobleY = cy;
  {
    let b: number;
    if (castleSeed >= 0 && S.layout !== 'radial') b = bearingOf(cells[castleSeed].cx - cx, cells[castleSeed].cy - cy);
    else if (input.downhillDeg !== undefined) b = input.downhillDeg + 180;
    else if (nearestWet) b = bearingOf(cx - nearestWet[0], cy - nearestWet[1]);
    else b = rnd(6, 6, 81) * 360;
    const [dx, dy] = dirOf(b);
    nobleX = cx + dx * 0.55 * R;
    nobleY = cy + dy * 0.55 * R;
  }
  if (want.has('noble') && si >= 1) claim(K_NOBLE, nobleX, nobleY, Math.round(nI * 0.12));
  if (want.has('craft') && si >= 1) {
    const per = Math.max(1, Math.round((nI * 0.15) / Math.max(1, entries.length)));
    if (Math.round(nI * 0.15) > 0)
      for (const en of entries) {
        const t = 0.12 * R;
        const [dx, dy] = dirOf(en.bearing);
        claim(K_CRAFT, en.x - dx * t, en.y - dy * t, per);
      }
  }
  if (want.has('slums') && si >= 2) {
    let px: number;
    let py: number;
    if (docksCells.length) {
      px = 0;
      py = 0;
      for (const i of docksCells) {
        px += cells[i].cx;
        py += cells[i].cy;
      }
      px /= docksCells.length;
      py /= docksCells.length;
    } else {
      const d = Math.hypot(nobleX - cx, nobleY - cy) || 1;
      px = cx - ((nobleX - cx) / d) * 0.8 * R;
      py = cy - ((nobleY - cy) / d) * 0.8 * R;
    }
    claim(K_SLUMS, px, py, Math.round(nI * 0.1), (i) => Math.hypot(cells[i].cx - cx, cells[i].cy - cy) > 0.45 * R);
  }
  for (const i of inners) if (kind[i] < 0) kind[i] = K_RES;
  const outsideCells: number[] = [];
  for (let i = 0; i < N; i++) if (role[i] === 2) outsideCells.push(i);
  if (want.has('slums') && si >= 2 && outsideCells.length)
    for (const en of entries) for (const i of byDist(en.x, en.y, outsideCells.filter((c) => kind[c] < 0)).slice(0, si >= 3 ? 2 : 1)) kind[i] = K_SLUMS;
  for (const i of outsideCells) if (kind[i] < 0) kind[i] = K_OUT;

  // ---- district components (quarters) and outlines
  const quarter = (i: number): number => {
    const k = kind[i];
    const c = cells[i];
    const ang = bearingOf(c.cx - cx, c.cy - cy) / 360;
    if (k === K_OUT) return Math.floor(ang * 6);
    if (k !== K_RES) return 0;
    const ringW = R / Math.max(1, Math.round(Math.sqrt(nI / 30)));
    const ring = Math.floor(Math.hypot(c.cx - cx, c.cy - cy) / ringW);
    const sectors = ring === 0 ? 1 : Math.max(1, Math.round((2 * PI * (ring + 0.5)) / 1.3));
    return ring * 64 + Math.floor(ang * sectors);
  };
  const comp = new Int32Array(N).fill(-1);
  const compCells: number[][] = [];
  for (let i = 0; i < N; i++) {
    if (role[i] === 0 || kind[i] < 0 || comp[i] >= 0) continue;
    const id = compCells.length;
    const q = quarter(i);
    const list = [i];
    comp[i] = id;
    for (let h = 0; h < list.length; h++) {
      const c = cells[list[h]];
      for (const nb of c.nb) {
        if (nb < 0 || comp[nb] >= 0 || role[nb] === 0 || kind[nb] !== kind[i] || quarter(nb) !== q) continue;
        comp[nb] = id;
        list.push(nb);
      }
    }
    compCells.push(list);
  }
  const districts: CityDistrict[] = [];
  for (let d = 0; d < compCells.length; d++) {
    const list = compCells[d];
    const k = kind[list[0]];
    let mx = 0;
    let my = 0;
    for (const i of list) {
      mx += cells[i].cx;
      my += cells[i].cy;
    }
    mx /= list.length;
    my /= list.length;
    const anchor = byDist(mx, my, list)[0];
    let outline = outlineOf((id) => comp[id] === d, boxOf(list), true, false);
    if (!outline) {
      let big = list[0];
      for (const i of list) if (cells[i].area > cells[big].area) big = i;
      outline = cells[big].poly.slice();
    }
    districts.push({ ref: `d${d}`, kind: DISTRICT_KINDS[k], name: bag.districtName(DISTRICT_KINDS[k], d), outline, x: cells[anchor].cx, y: cells[anchor].cy });
  }

  // ---- edge kinds: 3 main, 2 street, 1 lane, 0 none
  const isSlum = (i: number) => kind[i] === K_SLUMS;
  const edgeKind: Uint8Array[] = cells.map((c, i) => {
    const n = c.vid.length;
    const ek = new Uint8Array(n);
    if (role[i] === 0) return ek;
    for (let e = 0; e < n; e++) {
      if (mainEdges.has(ekey(c.vid[e], c.vid[(e + 1) % n]))) {
        ek[e] = 3;
        continue;
      }
      const nb = c.nb[e];
      const rn = nb >= 0 ? role[nb] : 0;
      if (role[i] === 1) ek[e] = rn === 1 ? (isSlum(i) || isSlum(nb) ? 1 : 2) : 2;
      else ek[e] = rn === 2 && (isSlum(i) || isSlum(nb)) ? 1 : rn === 1 ? 2 : 0;
    }
    return ek;
  });
  const halfOf = [laneW / 2, laneW / 2, streetW / 2, mainW / 2];

  // ---- other streets: chained ward edges
  const eA: number[] = [];
  const eB: number[] = [];
  const eK: number[] = [];
  for (let i = 0; i < N; i++) {
    if (role[i] === 0) continue;
    const c = cells[i];
    const n = c.vid.length;
    for (let e = 0; e < n; e++) {
      const k = edgeKind[i][e];
      if (k !== 1 && k !== 2) continue;
      const nb = c.nb[e];
      if (nb >= 0 && role[nb] !== 0 && nb < i) continue;
      const a = c.vid[e];
      const b = c.vid[(e + 1) % n];
      if (a === b || wet((vx[a] + vx[b]) / 2, (vy[a] + vy[b]) / 2) || wet(vx[a] * 0.8 + vx[b] * 0.2, vy[a] * 0.8 + vy[b] * 0.2) || wet(vx[a] * 0.2 + vx[b] * 0.8, vy[a] * 0.2 + vy[b] * 0.8)) continue;
      eA.push(a);
      eB.push(b);
      eK.push(k);
    }
  }
  const E = eA.length;
  const inc = new Map<number, number[]>();
  for (let e = 0; e < E; e++)
    for (const v of [eA[e], eB[e]]) {
      const l = inc.get(v);
      if (l) l.push(e);
      else inc.set(v, [e]);
    }
  const pair = new Int32Array(2 * E).fill(-1);
  const endAt = (e: number, v: number) => (eA[e] === v ? 0 : 1);
  for (const [v, list] of inc) {
    if (list.length < 2) continue;
    const pairs: [number, number, number][] = [];
    for (let a = 0; a < list.length; a++)
      for (let b = a + 1; b < list.length; b++) {
        const e1 = list[a];
        const e2 = list[b];
        if (eK[e1] !== eK[e2]) continue;
        const o1 = eA[e1] === v ? eB[e1] : eA[e1];
        const o2 = eA[e2] === v ? eB[e2] : eA[e2];
        const d1x = vx[o1] - vx[v];
        const d1y = vy[o1] - vy[v];
        const d2x = vx[o2] - vx[v];
        const d2y = vy[o2] - vy[v];
        const cosv = (d1x * d2x + d1y * d2y) / (Math.hypot(d1x, d1y) * Math.hypot(d2x, d2y) || 1);
        if (cosv < -0.82) pairs.push([cosv, e1, e2]);
      }
    pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
    for (const [, e1, e2] of pairs) {
      const s1 = e1 * 2 + endAt(e1, v);
      const s2 = e2 * 2 + endAt(e2, v);
      if (pair[s1] >= 0 || pair[s2] >= 0) continue;
      pair[s1] = s2;
      pair[s2] = s1;
    }
  }
  const visited = new Uint8Array(E);
  const chains: { pts: number[]; kind: number }[] = [];
  const walk = (e0: number, startEnd: number) => {
    let cur = e0;
    let se = startEnd;
    const v0 = se === 0 ? eA[cur] : eB[cur];
    const pts = [vx[v0], vy[v0]];
    for (;;) {
      visited[cur] = 1;
      const far = 1 - se;
      const v = far === 0 ? eA[cur] : eB[cur];
      pts.push(vx[v], vy[v]);
      const link = pair[cur * 2 + far];
      if (link < 0) break;
      const nxt = link >> 1;
      if (visited[nxt]) break;
      cur = nxt;
      se = link & 1;
    }
    chains.push({ pts, kind: eK[e0] });
  };
  for (let e = 0; e < E; e++) {
    if (visited[e]) continue;
    if (pair[e * 2] < 0) walk(e, 0);
    else if (pair[e * 2 + 1] < 0) walk(e, 1);
  }
  for (let e = 0; e < E; e++) if (!visited[e]) walk(e, 0);

  const streets: CityStreet[] = [];
  for (const m of mains) streets.push({ ref: `s${streets.length}`, kind: 'main', points: m.pts, width: mainW, name: m.name });
  const chainLen = chains.map((c) => polylineLength(c.pts));
  const named = new Set(
    chains
      .map((_, i) => i)
      .filter((i) => chains[i].kind === 2)
      .sort((a, b) => chainLen[b] - chainLen[a] || a - b)
      .slice(0, Math.min(30, Math.ceil(chains.length * 0.08))),
  );
  chains.forEach((c, i) => {
    const st: CityStreet = { ref: `s${streets.length}`, kind: c.kind === 1 ? 'lane' : 'street', points: c.pts, width: c.kind === 1 ? laneW : streetW };
    if (named.has(i)) st.name = bag.streetName(i);
    streets.push(st);
  });

  // ---- wards inset by their streets
  const insetCell: (Poly | null)[] = cells.map((c, i) => {
    if (role[i] === 0) return null;
    const ek = edgeKind[i];
    const d: number[] = [];
    for (let e = 0; e < ek.length; e++) d.push(halfOf[ek[e]]);
    return inset(c.poly, d);
  });

  // ---- buildings
  const buildings: CityBuilding[] = [];
  const bCx: number[] = [];
  const bCy: number[] = [];
  const bArea: number[] = [];
  const bKind: number[] = [];
  const plazas: CityPlaza[] = [];
  const fields: { ref: string; points: number[] }[] = [];
  const maxSt = MAX_STOREYS[si];
  const okPlace = (p: Poly, cxp: number, cyp: number): boolean => {
    if (wet(cxp, cyp)) return false;
    for (let v = 0; v < p.length; v += 2) {
      const x = p[v];
      const y = p[v + 1];
      if (x < 0 || y < 0 || x > W || y > H || wet(x, y)) return false;
    }
    return true;
  };
  const addBuilding = (p: Poly, cell: number, use: BuildingUse, storeys: number, check = true): number => {
    const [bx, by] = centroid(p);
    if (check && (!okPlace(p, bx, by) || nearMain(p, mainW / 2 + 0.3))) return -1;
    const idx = buildings.length;
    buildings.push({ ref: `b${idx}`, points: p, districtRef: comp[cell] >= 0 ? `d${comp[cell]}` : 'd0', use, storeys: Math.max(1, Math.min(4, storeys)) });
    bCx.push(bx);
    bCy.push(by);
    bArea.push(Math.abs(polyArea(p)));
    bKind.push(kind[cell]);
    return idx;
  };
  const capArea = (p: Poly, use: BuildingUse): Poly => {
    const a = Math.abs(polyArea(p));
    const max = (MAX_AREA_M2[use] * (use === 'house' || use === 'shop' ? 0.6 + 0.8 * S.density : 1)) / (mpp * mpp);
    if (a <= max) return p;
    const [x, y] = centroid(p);
    return scaleAbout(p, x, y, Math.sqrt(max / a));
  };
  const minArea = 10 / (mpp * mpp);
  /** A building on its lot: a rectangle standing on the lot's street front (the longest lot edge
   * on the ward's boundary), as deep as its use and no bigger than MAX_AREA_M2, clipped to the lot
   * inset by half the gap. A lot with no street front (a back lot) shrinks about its centre. */
  const shapeBuilding = (lot: Poly, ward: Poly, use: BuildingUse, h: number): Poly | null => {
    const L = inset(lot, gap / 2);
    if (!L) return null;
    let fi = -1;
    let fl = 0;
    for (let e = 0; e < lot.length; e += 2) {
      const f = (e + 2) % lot.length;
      const len = Math.hypot(lot[f] - lot[e], lot[f + 1] - lot[e + 1]);
      if (len <= fl) continue;
      const mx = (lot[e] + lot[f]) / 2;
      const my = (lot[e + 1] + lot[f + 1]) / 2;
      for (let w = 0; w < ward.length; w += 2) {
        const x = (w + 2) % ward.length;
        if (segDist2(mx, my, ward[w], ward[w + 1], ward[x], ward[x + 1]) < 1e-4) {
          fi = e;
          fl = len;
          break;
        }
      }
    }
    if (fi < 0) return capArea(L, use);
    const f = (fi + 2) % lot.length;
    const ux = (lot[f] - lot[fi]) / fl;
    const uy = (lot[f + 1] - lot[fi + 1]) / fl;
    const mx = (lot[fi] + lot[f]) / 2;
    const my = (lot[fi + 1] + lot[f + 1]) / 2;
    const [lcx, lcy] = centroid(lot);
    let nx = -uy;
    let ny = ux;
    if ((lcx - mx) * nx + (lcy - my) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }
    const [lo, hi] = FRONT_DEPTH_M[use];
    const depth = (lo + (hi - lo) * h) / mpp;
    const maxA = (MAX_AREA_M2[use] * (use === 'house' || use === 'shop' ? 0.6 + 0.8 * S.density : 1)) / (mpp * mpp);
    const half = Math.min(fl, maxA / depth) / 2;
    let q = clip(L, mx, my, nx, ny, depth);
    if (q.length >= 6) q = clip(q, mx, my, ux, uy, half);
    if (q.length >= 6) q = clip(q, mx, my, -ux, -uy, half);
    return q.length >= 6 ? capArea(q, use) : null;
  };
  const lotsOf = (p: Poly, tgt: number, out: Poly[], depth: number) => {
    const a = Math.abs(polyArea(p));
    if (a <= tgt * 1.5 || depth > 16) {
      out.push(p);
      return;
    }
    let li = 0;
    let ll = -1;
    for (let i = 0; i < p.length; i += 2) {
      const j = (i + 2) % p.length;
      const l = (p[j] - p[i]) ** 2 + (p[j + 1] - p[i + 1]) ** 2;
      if (l > ll) {
        ll = l;
        li = i;
      }
    }
    const lj = (li + 2) % p.length;
    const len = Math.sqrt(ll);
    const t = 0.35 + 0.3 * rnd(q4(p[li] + p[lj]), q4(p[li + 1] + p[lj + 1]), 0x101 + depth);
    const px = p[li] + (p[lj] - p[li]) * t;
    const py = p[li + 1] + (p[lj + 1] - p[li + 1]) * t;
    const nx = (p[lj] - p[li]) / len;
    const ny = (p[lj + 1] - p[li + 1]) / len;
    const A = clip(p, px, py, nx, ny, 0);
    const B = clip(p, px, py, -nx, -ny, 0);
    if (A.length < 6 || B.length < 6) {
      out.push(p);
      return;
    }
    lotsOf(A, tgt, out, depth + 1);
    lotsOf(B, tgt, out, depth + 1);
  };
  /** Splits a convex polygon across its longest edge at t: [the part at the edge's start, the rest]. */
  const splitAt = (p: Poly, t: number): [Poly, Poly] => {
    let li = 0;
    let ll = -1;
    for (let i = 0; i < p.length; i += 2) {
      const j = (i + 2) % p.length;
      const l = (p[j] - p[i]) ** 2 + (p[j + 1] - p[i + 1]) ** 2;
      if (l > ll) {
        ll = l;
        li = i;
      }
    }
    const lj = (li + 2) % p.length;
    const len = Math.sqrt(ll) || 1;
    const nx = (p[lj] - p[li]) / len;
    const ny = (p[lj + 1] - p[li + 1]) / len;
    const px = p[li] + (p[lj] - p[li]) * t;
    const py = p[li + 1] + (p[lj + 1] - p[li + 1]) * t;
    return [clip(p, px, py, nx, ny, 0), clip(p, px, py, -nx, -ny, 0)];
  };

  // special wards: the market plaza, the temple and its yard, the keep and its yard
  let keepIdx = -1;
  const special = new Set<number>();
  if (marketCell >= 0 && insetCell[marketCell]) {
    special.add(marketCell);
    const plaza = insetCell[marketCell]!;
    plazas.push({ ref: `p${plazas.length}`, kind: 'market', points: plaza, name: districts[comp[marketCell]]?.name });
  }
  if (templeSeed >= 0 && insetCell[templeSeed]) {
    special.add(templeSeed);
    const [yard, lot] = splitAt(insetCell[templeSeed]!, 0.35);
    if (yard.length >= 6) plazas.push({ ref: `p${plazas.length}`, kind: 'temple-yard', points: yard });
    const b = lot.length >= 6 ? inset(lot, gap) : null;
    if (b) addBuilding(capArea(b, 'temple'), templeSeed, 'temple', Math.min(3, maxSt + 1));
  }
  if (castleSeed >= 0 && insetCell[castleSeed]) {
    special.add(castleSeed);
    const [yard, lot] = splitAt(insetCell[castleSeed]!, 0.4);
    if (yard.length >= 6) plazas.push({ ref: `p${plazas.length}`, kind: 'castle-yard', points: yard });
    const b = lot.length >= 6 ? inset(lot, gap) : null;
    if (b) keepIdx = addBuilding(capArea(b, 'keep'), castleSeed, 'keep', 4);
  }
  // stalls on the market
  if (marketCell >= 0 && plazas.length && plazas[0].kind === 'market') {
    const plaza = plazas[0].points;
    const inner = inset(plaza, Math.max(1.5 / mpp, 1));
    const nStalls = [2, 4, 7, 12, 18][si];
    if (inner) {
      let li = 0;
      let ll = -1;
      for (let i = 0; i < plaza.length; i += 2) {
        const j = (i + 2) % plaza.length;
        const l = (plaza[j] - plaza[i]) ** 2 + (plaza[j + 1] - plaza[i + 1]) ** 2;
        if (l > ll) {
          ll = l;
          li = i;
        }
      }
      const lj = (li + 2) % plaza.length;
      const len = Math.sqrt(ll) || 1;
      const ux = (plaza[lj] - plaza[li]) / len;
      const uy = (plaza[lj + 1] - plaza[li + 1]) / len;
      const hw = 1.75 / mpp;
      const hh = 1.25 / mpp;
      const sp = 9 / mpp;
      const [pcx, pcy] = centroid(plaza);
      const cand: [number, number, number][] = [];
      const reach = Math.ceil(Math.sqrt(Math.abs(polyArea(plaza))) / sp) + 1;
      for (let j = -reach; j <= reach; j++)
        for (let i = -reach; i <= reach; i++) {
          const x = pcx + ux * i * sp - uy * j * sp;
          const y = pcy + uy * i * sp + ux * j * sp;
          const rect = [x - ux * hw + uy * hh, y - uy * hw - ux * hh, x + ux * hw + uy * hh, y + uy * hw - ux * hh, x + ux * hw - uy * hh, y + uy * hw + ux * hh, x - ux * hw - uy * hh, y - uy * hw + ux * hh];
          let ok = true;
          for (let v = 0; v < 8 && ok; v += 2) ok = pointInConvex(inner, rect[v], rect[v + 1]);
          if (ok) cand.push([rnd(i, j, 0x5a11), x, y]);
        }
      cand.sort((a, b) => a[0] - b[0]);
      for (const [, x, y] of cand.slice(0, nStalls)) {
        const rect = [x - ux * hw + uy * hh, y - uy * hw - ux * hh, x + ux * hw + uy * hh, y + uy * hw - ux * hh, x + ux * hw - uy * hh, y + uy * hw + ux * hh, x - ux * hw - uy * hh, y - uy * hw + ux * hh];
        addBuilding(rect, marketCell, 'stall', 1);
      }
    }
  }

  // the ordinary wards, calibrated to land near the target count
  const fixedCount = buildings.length;
  const wardList = inners.filter((i) => !special.has(i) && insetCell[i]);
  const outSlums = outsideCells.filter((i) => kind[i] === K_SLUMS && insetCell[i]);
  let effArea = 0;
  for (const i of [...wardList, ...outSlums]) effArea += Math.abs(polyArea(insetCell[i]!)) / LOT_FACTOR[kind[i]];
  const fill = 0.78 - (1 - S.density) * 0.15;
  let A0 = Math.max(minArea * 2, (effArea * fill) / Math.max(1, target - fixedCount));
  const genWards = () => {
    for (const i of [...wardList, ...outSlums]) {
      const k = kind[i];
      const lots: Poly[] = [];
      lotsOf(insetCell[i]!, A0 * LOT_FACTOR[k], lots, 0);
      const d = Math.hypot(cells[i].cx - cx, cells[i].cy - cy);
      const central = Math.max(0, 1 - d / R);
      for (let li = 0; li < lots.length; li++) {
        const lot = lots[li];
        const [lx, ly] = centroid(lot);
        const h1 = rnd(q4(lx), q4(ly), 0x201);
        const h2 = rnd(q4(lx), q4(ly), 0x202);
        if ((k === K_RES || k === K_NOBLE) && h1 < (1 - S.density) * 0.22) continue; // a garden
        const onMain = mains.length > 0 && nearMain(lot, mainW / 2 + gap + 6 / mpp);
        let use: BuildingUse = 'house';
        const la = Math.abs(polyArea(lot));
        if (k === K_MARKET) use = h2 < 0.65 ? 'shop' : 'house';
        else if (k === K_TEMPLE) use = h2 < 0.3 ? 'shop' : h2 < 0.4 ? 'hall' : 'house';
        else if (k === K_NOBLE) use = la >= 2.5 * A0 || h2 < 0.5 ? 'manor' : 'house';
        else if (k === K_DOCKS) use = h2 < 0.55 ? 'warehouse' : h2 < 0.7 ? 'shop' : 'house';
        else if (k === K_CRAFT) use = h2 < 0.55 ? 'shop' : 'house';
        else if (k === K_CASTLE) use = h2 < 0.4 ? 'hall' : h2 < 0.55 ? 'tower' : 'house';
        else if (k === K_RES) use = (onMain && h2 < 0.6) || h2 < 0.06 ? 'shop' : 'house';
        const capped = shapeBuilding(lot, insetCell[i]!, use, h1);
        if (!capped) continue;
        if (Math.abs(polyArea(capped)) < minArea) continue;
        let st = 1 + Math.floor((central * 0.9 + h2 * 0.7) * (maxSt - 1) * (0.6 + 0.4 * S.density) + 0.3 + (k === K_MARKET ? 0.4 : 0));
        if (use === 'warehouse') st = Math.min(2, maxSt);
        else if (use === 'manor') st = Math.min(maxSt, 2 + (h1 < 0.5 ? 1 : 0));
        else if (use === 'tower') st = 4;
        else if (use === 'hall') st = Math.max(2, Math.min(st, maxSt));
        addBuilding(capped, i, use, Math.min(st, Math.max(maxSt, use === 'tower' ? 4 : 1)));
        if (buildings.length >= 3 * HARD_CAP) return;
      }
    }
  };
  const reset = () => {
    buildings.length = fixedCount;
    bCx.length = bCy.length = bArea.length = bKind.length = fixedCount;
  };
  for (let attempt = 0; attempt < 4; attempt++) {
    genWards();
    const got = buildings.length - fixedCount;
    const want2 = Math.max(1, target - fixedCount);
    const capOk = buildings.length <= HARD_CAP * 0.96;
    if ((attempt === 3 && capOk) || (got >= want2 * 0.85 && got <= want2 * 1.15 && capOk)) break;
    if (attempt === 3) {
      buildings.length = bCx.length = bCy.length = bArea.length = bKind.length = Math.floor(HARD_CAP * 0.96);
      break;
    }
    A0 = Math.max(minArea * 2, A0 * (got / want2 || 0.5));
    reset();
  }

  // outside the walls: farmsteads and field strips
  for (const i of outsideCells) {
    if (kind[i] !== K_OUT || !insetCell[i] || buildings.length >= HARD_CAP) continue;
    const P = insetCell[i]!;
    const h = rnd(i, 0, 0x301);
    let rest = P;
    if (h < 0.65) {
      const [a, b] = splitAt(P, 0.22);
      const small = Math.abs(polyArea(a)) <= Math.abs(polyArea(b)) ? a : b;
      rest = small === a ? b : a;
      const fb = small.length >= 6 ? inset(small, gap * 2) : null;
      if (fb) addBuilding(capArea(fb, 'farm'), i, 'farm', 1);
    }
    if (rest.length < 6) continue;
    const strips: Poly[] = [];
    lotsOf(rest, Math.abs(polyArea(rest)) / (2 + Math.floor(rnd(i, 1, 0x302) * 3)), strips, 0);
    for (const st of strips) {
      const f = inset(st, 0.8 / mpp);
      if (!f) continue;
      const [fx, fy] = centroid(f);
      if (!okPlace(f, fx, fy) || nearMain(f, mainW / 2 + 1)) continue;
      fields.push({ ref: `f${fields.length}`, points: f });
    }
  }
  // an open town without outside wards: a few houses along the arriving roads
  if (!wantOutside) {
    const per = [1, 2, 3, 4, 4][si];
    for (const m of mains) {
      if (m.innerFrom === 0) continue;
      const en = entries[m.entry];
      const [dx, dy] = dirOf(en.bearing);
      let rMax = 0;
      for (const i of inners) rMax = Math.max(rMax, Math.hypot(cells[i].sx - cx, cells[i].sy - cy));
      const t0 = Math.max(0, rMax + 0.8 * s - Math.hypot(en.x - cx, en.y - cy));
      for (let k = 0; k < per; k++) {
        const t = t0 + k * (14 / mpp);
        const side = k % 2 ? 1 : -1;
        const off = mainW / 2 + 5.5 / mpp;
        const px = en.x + dx * t - dy * side * off;
        const py = en.y + dy * t + dx * side * off;
        const hw = 4.5 / mpp;
        const hh = 3 / mpp;
        const rect = [px - dx * hw + dy * hh, py - dy * hw - dx * hh, px + dx * hw + dy * hh, py + dy * hw - dx * hh, px + dx * hw - dy * hh, py + dy * hw + dx * hh, px - dx * hw - dy * hh, py - dy * hw + dx * hh];
        const clash = bCx.some((bx, bi) => Math.abs(bx - px) < 12 / mpp + 1 && Math.abs(bCy[bi] - py) < 12 / mpp + 1);
        if (clash) continue;
        const cell = marketCell >= 0 ? marketCell : 0;
        const idx = addBuilding(rect, cell, 'house', 1);
        if (idx >= 0) bKind[idx] = K_OUT;
      }
    }
  }

  // ---- piers from the docks
  const docks: { ref: string; points: number[] }[] = [];
  if (docksCells.length) {
    const maxPiers = [0, 2, 6, 14, 24][si];
    const starts: [number, number][] = [];
    for (const i of docksCells) {
      const c = cells[i];
      for (let v = 0; v < c.poly.length && docks.length < maxPiers; v += 2) {
        const j = (v + 2) % c.poly.length;
        const mx = (c.poly[v] + c.poly[j]) / 2;
        const my = (c.poly[v + 1] + c.poly[j + 1]) / 2;
        let nx = -(c.poly[j + 1] - c.poly[v + 1]);
        let ny = c.poly[j] - c.poly[v];
        const nl = Math.hypot(nx, ny) || 1;
        nx /= nl;
        ny /= nl;
        if (nx * (mx - c.cx) + ny * (my - c.cy) < 0) {
          nx = -nx;
          ny = -ny;
        }
        // walk out from the ward's centre line to the shore; the pier starts there
        const back = (mx - c.cx) * nx + (my - c.cy) * ny;
        let qx = mx - nx * back;
        let qy = my - ny * back;
        if (wet(qx, qy)) continue;
        let t = 0;
        const reach = back + 0.4 * R;
        while (t < reach && !wet(qx + nx * t, qy + ny * t)) t += 1;
        if (t >= reach) continue;
        qx += nx * t;
        qy += ny * t;
        const L = (22 + 20 * rnd(i, v, 0x401)) / mpp;
        if (!wet(qx + nx * L * 0.5, qy + ny * L * 0.5) || !wet(qx + nx * L, qy + ny * L)) continue;
        if (starts.some(([x, y]) => (x - qx) ** 2 + (y - qy) ** 2 < (28 / mpp) ** 2)) continue;
        starts.push([qx, qy]);
        const hw = 2.5 / mpp;
        docks.push({ ref: `k${docks.length}`, points: [qx - ny * hw, qy + nx * hw, qx + nx * L - ny * hw, qy + ny * L + nx * hw, qx + nx * L + ny * hw, qy + ny * L - nx * hw, qx + ny * hw, qy - nx * hw] });
      }
    }
  }

  // ---- citadel ring
  let citadel: CityResult['citadel'] = null;
  if (citadelWanted && castleSeed >= 0 && keepIdx >= 0) {
    const castle = inners.filter((i) => kind[i] === K_CASTLE);
    const loop = outlineOf((id) => kind[id] === K_CASTLE && role[id] === 1, boxOf(castle), false, true);
    if (loop) citadel = { loop, keepRef: buildings[keepIdx].ref };
  }

  // ---- landmarks by rule
  const landmarks: CityLandmark[] = [];
  const nLand = S.landmarks === 0 ? 0 : Math.max(1, Math.round([0, 4, 9, 18][S.landmarks] * [0.4, 0.6, 1, 1.2, 1.4][si]));
  const taken = new Set<number>();
  const distOf = (k: number) => districts.filter((d) => d.kind === DISTRICT_KINDS[k]);
  const biggestOf = (k: number) => {
    const ds = distOf(k);
    let best: CityDistrict | null = null;
    let bn = -1;
    for (const d of ds) {
      const n = compCells[+d.ref.slice(1)].length;
      if (n > bn) {
        bn = n;
        best = d;
      }
    }
    return best;
  };
  const marketD = marketCell >= 0 ? districts[comp[marketCell]] : null;
  const pickNear = (px: number, py: number, ok: (b: number) => boolean): number => {
    let best = -1;
    let bd = Infinity;
    for (let b = 0; b < buildings.length; b++) {
      if (taken.has(b) || !ok(b)) continue;
      const u = buildings[b].use;
      if (u === 'stall' || u === 'keep') continue;
      const d = (bCx[b] - px) ** 2 + (bCy[b] - py) ** 2;
      if (d < bd) {
        bd = d;
        best = b;
      }
    }
    return best;
  };
  const pickBig = (ok: (b: number) => boolean): number => {
    let best = -1;
    let ba = -1;
    for (let b = 0; b < buildings.length; b++) {
      if (taken.has(b) || !ok(b) || buildings[b].use === 'stall' || buildings[b].use === 'keep') continue;
      if (bArea[b] > ba) {
        ba = bArea[b];
        best = b;
      }
    }
    return best;
  };
  const inDist = (d: CityDistrict | null) => (b: number) => !!d && buildings[b].districtRef === d.ref;
  const ofKind = (k: number) => (b: number) => bKind[b] === k;
  const innerB = (b: number) => bKind[b] !== K_OUT;
  const USE_OF: Record<LandmarkKind, BuildingUse> = {
    inn: 'inn',
    tavern: 'inn',
    shrine: 'temple',
    temple: 'temple',
    guildhall: 'hall',
    smithy: 'shop',
    fence: 'shop',
    'thieves-den': 'house',
    'haunted-house': 'house',
    alchemist: 'shop',
    bathhouse: 'hall',
    stables: 'hall',
    library: 'hall',
    barracks: 'hall',
    manor: 'manor',
    warehouse: 'warehouse',
    lighthouse: 'tower',
    graveyard: 'temple',
  };
  const IMPORTANCE: Record<LandmarkKind, number> = {
    temple: 10,
    guildhall: 8,
    library: 7,
    barracks: 7,
    manor: 6,
    lighthouse: 6,
    inn: 5,
    'haunted-house': 5,
    tavern: 4,
    bathhouse: 4,
    alchemist: 4,
    shrine: 3,
    graveyard: 3,
    warehouse: 3,
    smithy: 3,
    'thieves-den': 2,
    stables: 2,
    fence: 1,
  };
  type Rule = () => { kind: LandmarkKind; b: number; why: string; gate?: string } | null;
  const rules: Rule[] = [];
  const entryIn = (g: number): [number, number] => {
    const en = entries[g];
    const [dx, dy] = dirOf(en.bearing);
    return [en.x - dx * 0.06 * R, en.y - dy * 0.06 * R];
  };
  const gateWord = walled && wall ? 'gate' : 'road';
  if (entries.length) {
    rules.push(() => {
      const [x, y] = entryIn(0);
      const b = pickNear(x, y, innerB);
      return b < 0 ? null : { kind: 'inn', b, why: `by the ${entries[0].name}, where travellers arrive` };
    });
  }
  rules.push(() => {
    const b = pickNear(mcx, mcy, innerB);
    return b < 0 ? null : { kind: 'tavern', b, why: `on ${marketD?.name ?? 'the market square'}, in the thick of trade` };
  });
  rules.push(() => {
    const tb = buildings.findIndex((b, i) => b.use === 'temple' && !taken.has(i));
    if (tb >= 0) return { kind: 'temple', b: tb, why: `the heart of ${districts[comp[templeSeed]]?.name ?? 'the temple quarter'}` };
    const b = pickNear(mcx, mcy, innerB);
    return b < 0 ? null : { kind: 'shrine', b, why: `a little shrine off ${marketD?.name ?? 'the market'}, where traders pray for fair prices` };
  });
  const craftD = biggestOf(K_CRAFT);
  if (craftD) rules.push(() => {
    const b = pickBig(inDist(craftD));
    return b < 0 ? null : { kind: 'guildhall', b, why: `where the guilds of ${craftD.name} meet` };
  });
  const nobleD = biggestOf(K_NOBLE);
  if (nobleD) rules.push(() => {
    const b = pickBig(inDist(nobleD));
    return b < 0 ? null : { kind: 'manor', b, why: `the grandest house in ${nobleD.name}` };
  });
  if (keepIdx >= 0) {
    const castleD = districts[comp[castleSeed]];
    rules.push(() => {
      const b = pickNear(bCx[keepIdx], bCy[keepIdx], (i) => bKind[i] === K_CASTLE || (i !== keepIdx && Math.hypot(bCx[i] - bCx[keepIdx], bCy[i] - bCy[keepIdx]) < s * 1.5));
      return b < 0 ? null : { kind: 'barracks', b, why: `inside ${castleD?.name ?? 'the castle'}, guarding the keep` };
    });
  } else if (wall && entries.length) {
    const g = entries.length - 1;
    rules.push(() => {
      const [x, y] = entryIn(g);
      const b = pickNear(x, y, innerB);
      return b < 0 ? null : { kind: 'barracks', b, why: `against the wall by the ${entries[g].name}, where the watch musters`, gate: entries[g].name };
    });
  }
  const docksD = biggestOf(K_DOCKS);
  if (S.site === 'coast' && wg && (docksD || docksCells.length || nearestWet)) {
    rules.push(() => {
      let best = -1;
      let bs2 = 0;
      const probe = 20 / mpp;
      for (let b = 0; b < buildings.length; b++) {
        if (taken.has(b) || !innerB(b) || buildings[b].use === 'stall' || buildings[b].use === 'keep') continue;
        if (docksD && bKind[b] !== K_DOCKS) continue;
        let w = 0;
        for (let k = 0; k < 8; k++) if (wet(bCx[b] + probe * cosT(k / 8), bCy[b] + probe * sinT(k / 8))) w++;
        if (w > bs2) {
          bs2 = w;
          best = b;
        }
      }
      return best < 0 ? null : { kind: 'lighthouse', b: best, why: "at the water's edge, where ships make for harbour" };
    });
  }
  if (docksD) rules.push(() => {
    const p = docks[0]?.points;
    const b = p ? pickNear(p[0], p[1], inDist(docksD)) : pickBig(inDist(docksD));
    return b < 0 ? null : { kind: 'warehouse', b, why: `on the quay at ${docksD.name}, close to the piers` };
  });
  for (let g = 1; g < entries.length; g++)
    rules.push(() => {
      const [x, y] = entryIn(g);
      const b = pickNear(x, y, innerB);
      return b < 0 ? null : { kind: 'inn', b, why: `by the ${entries[g].name}, where travellers arrive` };
    });
  rules.push(() => {
    if (craftD) {
      const b = pickNear(craftD.x, craftD.y, inDist(craftD));
      if (b >= 0) return { kind: 'smithy', b, why: `in ${craftD.name}, among the forges` };
    }
    const g = Math.min(1, entries.length - 1);
    if (g < 0) return null;
    const [x, y] = entryIn(g);
    const b = pickNear(x, y, innerB);
    return b < 0 ? null : { kind: 'smithy', b, why: `near the ${entries[g].name}, shoeing horses for the ${gateWord === 'gate' ? 'road' : 'way on'}` };
  });
  if (entries.length)
    rules.push(() => {
      const g = entries.length > 1 ? 1 : 0;
      const [x, y] = entryIn(g);
      const b = pickNear(x, y, () => true);
      return b < 0 ? null : { kind: 'stables', b, why: `just by the ${entries[g].name}, for travellers' horses` };
    });
  rules.push(() => {
    const d = craftD ?? marketD;
    const b = d ? pickNear(d.x, d.y, inDist(d)) : -1;
    return b < 0 ? null : { kind: 'alchemist', b, why: `on the edge of ${d!.name}, its windows full of coloured glass` };
  });
  rules.push(() => {
    if (input.rivers.length) {
      const b = pickNear(mcx, mcy, (i) => innerB(i) && [0, 1, 2, 3].some((k) => wet(bCx[i] + (25 / mpp) * cosT(k / 4), bCy[i] + (25 / mpp) * sinT(k / 4))));
      if (b >= 0) return { kind: 'bathhouse', b, why: 'by the river, where the water runs clean' };
    }
    const t = templeSeed >= 0 ? cells[templeSeed] : null;
    const b = pickNear(t ? t.cx : mcx, t ? t.cy : mcy, innerB);
    return b < 0 ? null : { kind: 'bathhouse', b, why: t ? 'beside the temple, for the cleansing rites' : `a short walk from ${marketD?.name ?? 'the market'}` };
  });
  rules.push(() => {
    const d = nobleD ?? biggestOf(K_TEMPLE);
    if (!d) return null;
    const b = pickBig(inDist(d));
    return b < 0 ? null : { kind: 'library', b, why: `in the quiet of ${d.name}, where scholars keep their books` };
  });
  rules.push(() => {
    if (nobleD) {
      const b = pickNear(nobleD.x, nobleD.y, inDist(nobleD));
      if (b >= 0) return { kind: 'haunted-house', b, why: `in ${nobleD.name}, empty for as long as anyone remembers` };
    }
    const b = pickNear(cx, cy, (i) => bKind[i] === K_RES);
    return b < 0 ? null : { kind: 'haunted-house', b, why: `in the oldest part of ${name}, ${buildings[b].districtRef ? districts[+buildings[b].districtRef.slice(1)]?.name : 'by the market'}, shuttered since the plague years` };
  });
  const slumsD = biggestOf(K_SLUMS);
  if (slumsD || docksD)
    rules.push(() => {
      const d = (slumsD ?? docksD)!;
      const b = pickNear(d.x, d.y, inDist(d));
      return b < 0 ? null : { kind: 'fence', b, why: `in ${d.name}, where nobody asks where things came from` };
    });
  if (slumsD)
    rules.push(() => {
      const b = pickNear(slumsD.x, slumsD.y, ofKind(K_SLUMS));
      return b < 0 ? null : { kind: 'thieves-den', b, why: `under ${slumsD.name}, out of sight of the watch` };
    });
  rules.push(() => {
    if (outsideCells.length && entries.length) {
      const [x, y] = [entries[entries.length - 1].x, entries[entries.length - 1].y];
      const b = pickNear(x, y, ofKind(K_OUT));
      if (b >= 0) return { kind: 'graveyard', b, why: `outside the ${wall ? 'walls' : 'town'}, beyond the ${entries[entries.length - 1].name}` };
    }
    const t = templeSeed >= 0 ? cells[templeSeed] : null;
    if (!t) return null;
    const b = pickNear(t.cx, t.cy, innerB);
    return b < 0 ? null : { kind: 'graveyard', b, why: 'behind the temple, in hallowed ground' };
  });
  for (const d of districts) {
    if (d.kind !== 'residential' && d.kind !== 'docks' && d.kind !== 'craft') continue;
    rules.push(() => {
      const b = pickNear(d.x, d.y, inDist(d));
      return b < 0 ? null : { kind: 'tavern', b, why: `the local of ${d.name}` };
    });
    if (d.kind === 'residential')
      rules.push(() => {
        const b = pickNear(d.x, d.y, inDist(d));
        return b < 0 ? null : { kind: 'shrine', b, why: `the corner shrine of ${d.name}` };
      });
  }
  for (const rule of rules) {
    if (landmarks.length >= nLand) break;
    const r = rule();
    if (!r) continue;
    taken.add(r.b);
    const bld = buildings[r.b];
    if (bld.use !== 'keep') bld.use = r.kind === 'haunted-house' && bKind[r.b] === K_NOBLE ? 'manor' : USE_OF[r.kind];
    if (bld.use === 'tower') bld.storeys = 4;
    const idx = landmarks.length;
    landmarks.push({
      ref: `l${idx}`,
      kind: r.kind,
      name: bag.landmarkName(r.kind, idx, { gate: r.gate }),
      x: bCx[r.b],
      y: bCy[r.b],
      buildingRef: bld.ref,
      districtRef: bld.districtRef,
      tier: 5,
      why: r.why,
    });
  }
  if (landmarks.length) {
    const order = landmarks.map((_, i) => i).sort((a, b) => IMPORTANCE[landmarks[b].kind] - IMPORTANCE[landmarks[a].kind] || a - b);
    landmarks[order[0]].tier = S.topTier as PinTier;
    const few = Math.max(1, Math.floor(landmarks.length / 4));
    for (let k = 1; k <= few && k < order.length; k++) landmarks[order[k]].tier = S.topTier === 5 ? 5 : 4;
  }

  // ---- labels
  const labels: CityLabel[] = [];
  if (S.labels) {
    let top = cy - R;
    if (buildings.length) {
      top = Infinity;
      for (let b = 0; b < buildings.length; b++) if (bKind[b] !== K_OUT) top = Math.min(top, bCy[b]);
      if (!Number.isFinite(top)) top = cy - R;
    }
    labels.push({ ref: 'n0', kind: 'city', text: name, x: cx, y: Math.max(12 / mpp, top - 14 / mpp) });
    for (const d of districts) labels.push({ ref: `n${labels.length}`, kind: 'district', text: d.name, x: d.x, y: d.y });
    for (const m of mains) {
      const inner = m.pts.slice(m.innerFrom);
      if (inner.length < 4) continue;
      const [x, y, dx, dy] = alongPolyline(inner, polylineLength(inner) / 2);
      let rot = atan2P(dy, dx);
      if (rot > PI / 2) rot -= PI;
      else if (rot < -PI / 2) rot += PI;
      labels.push({ ref: `n${labels.length}`, kind: 'street', text: m.name, x, y, rotation: Math.round(rot * 1000) / 1000 });
    }
    for (const l of landmarks) labels.push({ ref: `n${labels.length}`, kind: 'landmark', text: l.name, x: l.x, y: l.y + 8 / mpp });
  }

  // ---- stats
  const PEOPLE: Record<BuildingUse, number> = { house: 4.5, shop: 4, inn: 8, temple: 3, hall: 2, warehouse: 0, keep: 30, tower: 0, manor: 12, farm: 7, stall: 0 };
  let pop = 0;
  for (const b of buildings) pop += b.use === 'house' || b.use === 'shop' ? PEOPLE[b.use] * b.storeys : PEOPLE[b.use];
  const areaPx = wallLoop ? Math.abs(polyArea(wallLoop)) : PI * R * R;

  const rp = (a: number[]) => a.map(r1);
  return {
    settings: S,
    name,
    centre: { x: r1(cx), y: r1(cy) },
    radius: r1(R),
    districts: districts.map((d) => ({ ...d, outline: rp(d.outline), x: r1(d.x), y: r1(d.y) })),
    streets: streets.map((st) => ({ ...st, points: rp(st.points), width: r1(st.width) })),
    buildings: buildings.map((b) => ({ ...b, points: rp(b.points) })),
    wall: wall
      ? {
          kind: wall.kind,
          loop: rp(wall.loop),
          segments: wall.segments.map(rp),
          towers: wall.towers.map((t) => ({ x: r1(t.x), y: r1(t.y) })),
          gates: wall.gates.map((g) => ({ ...g, x: r1(g.x), y: r1(g.y), bearingDeg: r1(g.bearingDeg) })),
        }
      : null,
    citadel: citadel ? { loop: rp(citadel.loop), keepRef: citadel.keepRef } : null,
    plazas: plazas.map((p) => ({ ...p, points: rp(p.points) })),
    bridges: bridges.map((b) => ({ ...b, points: rp(b.points) })),
    docks: docks.map((b) => ({ ...b, points: rp(b.points) })),
    fields: fields.map((b) => ({ ...b, points: rp(b.points) })),
    landmarks: landmarks.map((l) => ({ ...l, x: r1(l.x), y: r1(l.y) })),
    labels: labels.map((l) => ({ ...l, x: r1(l.x), y: r1(l.y) })),
    stats: { buildings: buildings.length, population: Math.round(pop), areaHa: Math.round((areaPx * mpp * mpp) / 1000) / 10 },
  };
}

/** FNV-1a over the canonical JSON of a result (the golden). */
export function cityFingerprint(r: CityResult): string {
  const s = JSON.stringify(r);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}
