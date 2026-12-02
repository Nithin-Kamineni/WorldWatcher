/** Plan 12 S2 (NM3, RR1, RR2): plates, crust and the relief they make. Pure and seeded.
 *
 * Two kinds of field, on purpose:
 *
 *   - CONTINUOUS fields - which plate a point is on, its crust, the continent it belongs to, old
 *     sutures, hotspot seamounts - are functions of the point itself plus a handful of seeded
 *     centres. They don't depend on the mesh, so the 20k-cell preview and the 200k-cell world have
 *     the same coasts and plate edges.
 *   - BOUNDARY fields - uplift and how "active" a margin is - need neighbours: each cell on a plate
 *     edge compares its plate's motion with its neighbour's (convergent / divergent / transform x
 *     continental / oceanic), then a Dijkstra over the mesh carries that edge's profile inland.
 *
 * Plates are a multiplicatively weighted, noise-warped Voronoi of seeded centres (uneven sizes,
 * ragged edges, not straight lines). Each turns about its own Euler pole on the globe (translates
 * on a flat map), which gives every boundary a direction of motion. Continents are grown from
 * craton centres with seeded areas (the size spread) and placed apart, so "4 continents" means
 * four; the continental share follows the land %. Heights are in units of 5 km.
 *
 * DETERMINISM: + - * /, sqrt, floor, imul and noise3's integer-hash noise. */
import { gnoise3 } from '../procgen/noise3';
import { cosT, sinT } from '../props/math';
import type { Mesh, MeshDomain } from './mesh';
import type { WorldSettings } from './settings';

export const HEIGHT_UNIT_M = 5000;

// ------------------------------------------------------------------------------ hashing

function hash(a: number, b: number, seed: number): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
export const rnd = (a: number, b: number, seed: number): number => hash(a, b, seed) / 4294967296;

/** Seeded point: uniform on the unit sphere, or uniform in the flat rectangle. */
function seededPoint(domain: MeshDomain, a: number, salt: number, seed: number, out: Float64Array): void {
  const u = rnd(a, salt, seed);
  const v = rnd(a, salt + 1, seed);
  if (domain.projection === 'sphere') {
    const z = 2 * u - 1;
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    out[0] = r * cosT(v);
    out[1] = r * sinT(v);
    out[2] = z;
  } else {
    out[0] = u * domain.width;
    out[1] = v * domain.height;
    out[2] = 0;
  }
}

// ------------------------------------------------------------------------------ noise

/** fBm of noise3, roughly -1..1. */
export function fbm3(x: number, y: number, z: number, oct: number, seed: number): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let f = 1;
  for (let o = 0; o < oct; o++) {
    sum += amp * gnoise3(x * f, y * f, z * f, (seed + o * 0x1f123bb5) | 0);
    norm += amp;
    amp *= 0.5;
    f *= 2.03;
  }
  return sum / norm;
}

/** Ridged noise 0..1: sharp crests where the noise crosses zero. */
export function ridged3(x: number, y: number, z: number, oct: number, seed: number): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let f = 1;
  for (let o = 0; o < oct; o++) {
    const n = 1 - Math.abs(gnoise3(x * f, y * f, z * f, (seed + o * 0x2c1b3c6d) | 0));
    sum += amp * n * n;
    norm += amp;
    amp *= 0.5;
    f *= 2.07;
  }
  return sum / norm;
}

/** (1 - x²)² on |x| < 1, else 0: a smooth bump. */
export const bump = (x: number): number => {
  const a = x < 0 ? -x : x;
  if (a >= 1) return 0;
  const t = 1 - a * a;
  return t * t;
};

/** x^k for a small whole k by repeated multiplication (Math.pow may differ in the last ulp). */
const powi = (x: number, k: number): number => {
  let r = 1;
  for (let i = 0; i < k; i++) r *= x;
  return r;
};

// ------------------------------------------------------------------------------ the model

export interface Plate {
  id: number;
  cx: number;
  cy: number;
  cz: number;
  /** Voronoi weight: < 1 grows the plate. */
  weight: number;
  /** Globe: Euler pole (unit) x angular speed. Flat: translation. */
  ax: number;
  ay: number;
  az: number;
  speed: number;
}

export interface Continent {
  cx: number;
  cy: number;
  cz: number;
  /** Chord radius (mesh units) of the craton's reach. */
  r: number;
  /** Old suture plane (normal) and offset; strength 0 = none. */
  sx: number;
  sy: number;
  sz: number;
  so: number;
  suture: number;
  micro: boolean;
  /** Lobes of the craton: x, y, z, r each (the continent is their union, so it is never a disc). */
  lobes: Float64Array;
}

export interface Hotspot {
  /** Seamounts of the chain, youngest first: x, y, z, radius, height. */
  mounts: Float64Array;
  count: number;
  /** On continental crust at its youngest point (a caldera, not a shield). */
  continental: boolean;
}

export interface TectonicModel {
  settings: WorldSettings;
  domain: MeshDomain;
  plates: Plate[];
  continents: Continent[];
  hotspots: Hotspot[];
  /** Height units. */
  mountainScale: number;
  warpAmp: number;
  /** Domain warp of the continents (mesh units). */
  crustWarp: number;
  /** Added to every signed crust distance so the continental share is what the land % asks for
   * (lobes and noise make the union's area unpredictable; `calibrateCrust` measures it). */
  crustBias: number;
  coastAmp: number;
  seeds: { warp: number; coast: number; relief: number; ridge: number; arc: number };
}

const SURFACE = 12.566370614359172; // 4π

/** Everything seeded: plate centres and motion, continent centres and sizes, sutures, hotspots. */
export function buildModel(s: WorldSettings, domain: MeshDomain): TectonicModel {
  const seed = s.seed | 0;
  const sphere = domain.projection === 'sphere';
  const p = new Float64Array(3);
  // ---- plates
  const plates: Plate[] = [];
  for (let i = 0; i < s.plates; i++) {
    seededPoint(domain, i, 11, seed, p);
    const q = new Float64Array(3);
    seededPoint({ ...domain, projection: 'sphere' }, i, 23, seed, q); // a random direction / pole
    const speed = 0.35 + 0.65 * rnd(i, 31, seed);
    plates.push({
      id: i,
      cx: p[0],
      cy: p[1],
      cz: p[2],
      weight: 0.72 + 0.56 * rnd(i, 37, seed),
      ax: sphere ? q[0] : q[0],
      ay: sphere ? q[1] : q[1],
      az: sphere ? q[2] : 0,
      speed,
    });
  }
  // ---- continents (cratons), placed apart, areas from the size spread
  const islandShare = s.islands * 0.12;
  const contShare = Math.min(0.97, (s.landPct / 100) * (1 - islandShare) * 1.22);
  const n = s.continents;
  const w: number[] = [];
  for (let i = 0; i < n; i++) w.push((1 - s.sizeSpread) + s.sizeSpread * (i === 0 ? 1 : 0.55 * powi(0.42, i - 1)) + 0.12 * (rnd(i, 41, seed) - 0.5));
  const wsum = w.reduce((a, b) => a + b, 0);
  const continents: Continent[] = [];
  const maxR = sphere ? 1.98 : Math.sqrt(domain.width * domain.width + domain.height * domain.height) * 0.7;
  for (let i = 0; i < n; i++) {
    const area = (contShare * SURFACE * w[i]) / wsum;
    const r = Math.min(maxR, Math.sqrt(area / Math.PI));
    // Best of 48 candidates: the one furthest (relative to the radii) from the others and,
    // on a flat map, from the frame.
    let best = -Infinity;
    const c = new Float64Array(3);
    for (let t = 0; t < 48; t++) {
      seededPoint(domain, i * 64 + t, 53, seed, p);
      let score = Infinity;
      for (const o of continents) {
        const dx = p[0] - o.cx;
        const dy = p[1] - o.cy;
        const dz = p[2] - o.cz;
        score = Math.min(score, Math.sqrt(dx * dx + dy * dy + dz * dz) - 0.95 * (r + o.r));
      }
      if (!sphere) {
        const edge = Math.min(p[0], domain.width - p[0], p[1], domain.height - p[1]);
        score = Math.min(score, edge - 0.55 * r);
      }
      if (score === Infinity) score = 0;
      if (score > best + 1e-12) {
        best = score;
        c.set(p);
      }
      if (score > 0.05 && t >= 3) break;
    }
    continents.push(withSuture({ cx: c[0], cy: c[1], cz: c[2], r, sx: 0, sy: 0, sz: 0, so: 0, suture: 0, micro: false, lobes: makeLobes(c[0], c[1], c[2], r, i, seed, domain) }, i, seed, domain));
  }
  // ---- micro-continents: islands near the coasts
  const micro = Math.round(s.islands * (sphere ? 26 : 14) * Math.min(1.5, 0.5 + s.landPct / 60));
  for (let k = 0; k < micro && continents.length; k++) {
    const host = continents[hash(k, 61, seed) % n];
    seededPoint({ ...domain, projection: 'sphere' }, k, 67, seed, p);
    const dist = host.r * (1.05 + 0.6 * rnd(k, 71, seed));
    let x = host.cx + p[0] * dist;
    let y = host.cy + p[1] * dist;
    let z = host.cz + (sphere ? p[2] * dist : 0);
    if (sphere) {
      const l = Math.sqrt(x * x + y * y + z * z) || 1;
      x /= l;
      y /= l;
      z /= l;
    } else {
      x = Math.min(domain.width, Math.max(0, x));
      y = Math.min(domain.height, Math.max(0, y));
    }
    const r = (0.025 + 0.05 * rnd(k, 73, seed)) * (sphere ? 1 : 1);
    continents.push({ cx: x, cy: y, cz: z, r, sx: 0, sy: 0, sz: 0, so: 0, suture: 0, micro: true, lobes: makeLobes(x, y, z, r, 1000 + k, seed, domain, 2) });
  }
  const model: TectonicModel = {
    settings: s,
    domain,
    plates,
    continents,
    hotspots: [],
    mountainScale: 0.4 + 0.85 * s.mountains,
    warpAmp: 0.2,
    crustWarp: 0.22 + 0.2 * s.roughness,
    crustBias: 0,
    coastAmp: 0.05 + 0.13 * s.roughness,
    seeds: { warp: seed ^ 0x6a09e667, coast: seed ^ 0x3c6ef372, relief: seed ^ 0x510e527f, ridge: seed ^ 0x1f83d9ab, arc: seed ^ 0x5be0cd19 },
  };
  model.crustBias = calibrateCrust(model, contShare);
  model.hotspots = buildHotspots(model);
  return model;
}

function withSuture(c: Continent, i: number, seed: number, domain: MeshDomain): Continent {
  if (rnd(i, 79, seed) > 0.75) return c;
  const q = new Float64Array(3);
  seededPoint({ ...domain, projection: 'sphere' }, i, 83, seed, q);
  if (domain.projection === 'flat') q[2] = 0;
  // Make the plane's normal tangent-ish to the continent and pass it off-centre.
  const dot = q[0] * c.cx + q[1] * c.cy + q[2] * c.cz;
  let nx = q[0];
  let ny = q[1];
  let nz = q[2];
  if (domain.projection === 'sphere') {
    nx -= dot * c.cx;
    ny -= dot * c.cy;
    nz -= dot * c.cz;
  }
  const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  nx /= l;
  ny /= l;
  nz /= l;
  const off = (rnd(i, 89, seed) - 0.5) * 0.6 * c.r;
  return { ...c, sx: nx, sy: ny, sz: nz, so: nx * c.cx + ny * c.cy + nz * c.cz + off, suture: 0.5 + 0.5 * rnd(i, 97, seed) };
}

/** A point's motion on plate `k` (globe: ω x p; flat: a translation). */
export function plateVelocity(pl: Plate, x: number, y: number, z: number, sphere: boolean, out: Float64Array): void {
  if (sphere) {
    out[0] = pl.speed * (pl.ay * z - pl.az * y);
    out[1] = pl.speed * (pl.az * x - pl.ax * z);
    out[2] = pl.speed * (pl.ax * y - pl.ay * x);
  } else {
    out[0] = pl.speed * pl.ax;
    out[1] = pl.speed * pl.ay;
    out[2] = 0;
  }
}

const W = new Float64Array(3);
function warp(m: TectonicModel, x: number, y: number, z: number, out: Float64Array): void {
  const f = 1.2;
  const s = m.seeds.warp;
  const zz = m.domain.projection === 'flat' ? 0.37 : z;
  out[0] = x + m.warpAmp * fbm3(x * f, y * f, zz * f, 3, s);
  out[1] = y + m.warpAmp * fbm3(x * f + 5.2, y * f + 1.3, zz * f + 7.7, 3, s);
  out[2] = m.domain.projection === 'flat' ? 0 : z + m.warpAmp * fbm3(x * f + 9.1, y * f + 3.7, zz * f + 2.9, 3, s);
}

/** The plate a point is on. */
export function plateAt(m: TectonicModel, x: number, y: number, z: number): number {
  warp(m, x, y, z, W);
  let best = 0;
  let bd = Infinity;
  for (const pl of m.plates) {
    const dx = W[0] - pl.cx;
    const dy = W[1] - pl.cy;
    const dz = W[2] - pl.cz;
    const d = (dx * dx + dy * dy + dz * dz) * pl.weight * pl.weight;
    if (d < bd) {
      bd = d;
      best = pl.id;
    }
  }
  return best;
}

export interface CrustSample {
  /** Signed distance (mesh units) to the continental edge: + inside. */
  sd: number;
  /** How far in, 0 (edge) .. 1 (centre) of the continent it is in; 0 outside. */
  frac: number;
  /** Index of the continent (or micro) it is nearest to. */
  cont: number;
}

/** Continental crust: the furthest-inside of the cratons' noise-warped discs. */
export function crustAt(m: TectonicModel, x: number, y: number, z: number, out: CrustSample): CrustSample {
  const zz = m.domain.projection === 'flat' ? 0.61 : z;
  const n1 = fbm3(x * 2.2, y * 2.2, zz * 2.2, 4, m.seeds.coast);
  const n2 = fbm3(x * 7.5 + 3.1, y * 7.5 + 8.2, zz * 7.5 + 1.4, 3, m.seeds.coast + 7);
  let bestSd = -Infinity;
  let bestI = 0;
  let bestFrac = 0;
  const a = m.crustWarp;
  const flat = m.domain.projection === 'flat';
  const wx = x + a * fbm3(x * 1.1 + 1.7, y * 1.1 + 4.1, zz * 1.1 + 0.3, 3, m.seeds.coast + 21);
  const wy = y + a * fbm3(x * 1.1 + 6.3, y * 1.1 + 2.2, zz * 1.1 + 8.8, 3, m.seeds.coast + 22);
  const wz = flat ? z : z + a * fbm3(x * 1.1 + 3.9, y * 1.1 + 7.4, zz * 1.1 + 5.5, 3, m.seeds.coast + 23);
  for (let i = 0; i < m.continents.length; i++) {
    const c = m.continents[i];
    // Quick reject: far outside the continent's reach.
    const qx = wx - c.cx;
    const qy = wy - c.cy;
    const qz = wz - c.cz;
    const reach = c.r * 1.6 + 0.3;
    if (qx * qx + qy * qy + qz * qz > reach * reach && bestSd > -0.3) continue;
    let core = -Infinity;
    const L = c.lobes;
    for (let l = 0; l < L.length; l += 4) {
      const dx = wx - L[l];
      const dy = wy - L[l + 1];
      const dz = wz - L[l + 2];
      const v = L[l + 3] - Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (v > core) core = v;
    }
    // Noise scaled with the continent so big ones get big bays and small ones stay islands.
    const k = c.micro ? 0.5 : 1;
    const sd = core + c.r * (0.22 + 0.3 * m.settings.roughness) * n1 * k + m.coastAmp * 0.35 * n2 + m.crustBias;
    if (sd > bestSd) {
      bestSd = sd;
      bestI = i;
      bestFrac = sd > 0 ? Math.min(1, sd / c.r) : 0;
    }
  }
  out.sd = bestSd;
  out.frac = bestFrac;
  out.cont = bestI;
  return out;
}

/** 1 main lobe + 3-5 offset ones (micro-continents: `extra`): a continent made of welded pieces. */
function makeLobes(x: number, y: number, z: number, r: number, i: number, seed: number, domain: MeshDomain, extra = -1): Float64Array {
  const count = extra >= 0 ? extra : 3 + (hash(i, 131, seed) % 3);
  const out = new Float64Array((count + 1) * 4);
  out.set([x, y, z, r * 0.62]);
  const q = new Float64Array(3);
  const sphere = domain.projection === 'sphere';
  for (let l = 0; l < count; l++) {
    seededPoint({ ...domain, projection: 'sphere' }, i * 16 + l, 137, seed, q);
    const off = r * (0.45 + 0.45 * rnd(i * 16 + l, 139, seed));
    let lx = x + q[0] * off;
    let ly = y + q[1] * off;
    let lz = sphere ? z + q[2] * off : 0;
    if (sphere) {
      const n = Math.sqrt(lx * lx + ly * ly + lz * lz) || 1;
      lx /= n;
      ly /= n;
      lz /= n;
    }
    out.set([lx, ly, lz, r * (0.22 + 0.3 * rnd(i * 16 + l, 149, seed))], (l + 1) * 4);
  }
  return out;
}

/** The bias that makes `share` of the surface continental, measured on a FIXED set of points (a
 * 6000-point Fibonacci sphere / 80 x 80 grid) - not the mesh - so preview and full runs agree. */
function calibrateCrust(m: TectonicModel, share: number): number {
  const sphere = m.domain.projection === 'sphere';
  const N = sphere ? 6000 : 6400;
  const sds = new Float64Array(N);
  const c: CrustSample = { sd: 0, frac: 0, cont: 0 };
  for (let i = 0; i < N; i++) {
    let x: number;
    let y: number;
    let z: number;
    if (sphere) {
      z = 1 - (2 * i + 1) / N;
      const r = Math.sqrt(Math.max(0, 1 - z * z));
      const t = i * 0.3819660112501051;
      const th = t - Math.floor(t);
      x = r * cosT(th);
      y = r * sinT(th);
    } else {
      x = (((i % 80) + 0.5) / 80) * m.domain.width;
      y = ((Math.floor(i / 80) + 0.5) / 80) * m.domain.height;
      z = 0;
    }
    sds[i] = crustAt(m, x, y, z, c).sd;
  }
  sds.sort();
  // the value with `share` of the samples above it
  const k = Math.min(N - 1, Math.max(0, Math.floor((1 - share) * N)));
  return -sds[k];
}

// ------------------------------------------------------------------------------ hotspots

function buildHotspots(m: TectonicModel): Hotspot[] {
  const s = m.settings;
  const count = Math.round(s.volcanism * (m.domain.projection === 'sphere' ? 9 : 3));
  const sphere = m.domain.projection === 'sphere';
  const out: Hotspot[] = [];
  const p = new Float64Array(3);
  const v = new Float64Array(3);
  const crust: CrustSample = { sd: 0, frac: 0, cont: 0 };
  for (let h = 0; h < count; h++) {
    seededPoint(m.domain, h, 101, s.seed, p);
    const plate = m.plates[plateAt(m, p[0], p[1], p[2])];
    const len = 5 + (hash(h, 103, s.seed) % 6);
    const mounts = new Float64Array(len * 5);
    let x = p[0];
    let y = p[1];
    let z = p[2];
    const continental = crustAt(m, x, y, z, crust).sd > 0;
    const step = 0.022;
    for (let k = 0; k < len; k++) {
      const young = 1 - k / (len + 1);
      mounts[k * 5] = x;
      mounts[k * 5 + 1] = y;
      mounts[k * 5 + 2] = z;
      mounts[k * 5 + 3] = (continental ? 0.05 : 0.03) * (1 - 0.04 * k) * (0.8 + 0.4 * rnd(h * 32 + k, 107, s.seed));
      // Shield height over the ocean floor: the youngest stand well clear of the sea, older ones
      // sink (subside) into seamounts; atolls sit just under it.
      mounts[k * 5 + 4] = continental ? 0.22 * young : 0.5 + 0.7 * young * young;
      plateVelocity(plate, x, y, z, sphere, v);
      const vl = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) || 1;
      // Older seamounts trail BEHIND the plate's motion.
      x -= (v[0] / vl) * step;
      y -= (v[1] / vl) * step;
      z -= (v[2] / vl) * step;
      if (sphere) {
        const l = Math.sqrt(x * x + y * y + z * z) || 1;
        x /= l;
        y /= l;
        z /= l;
      }
    }
    out.push({ mounts, count: len, continental });
  }
  return out;
}

/** Height the hotspot chains add at a point (over whatever crust is there). */
export function hotspotAt(m: TectonicModel, x: number, y: number, z: number): number {
  let add = 0;
  for (const h of m.hotspots) {
    const a = h.mounts;
    for (let k = 0; k < h.count; k++) {
      const r = a[k * 5 + 3];
      const dx = x - a[k * 5];
      if (dx > r || dx < -r) continue;
      const dy = y - a[k * 5 + 1];
      if (dy > r || dy < -r) continue;
      const dz = z - a[k * 5 + 2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= r * r) continue;
      const t = 1 - d2 / (r * r);
      const v = a[k * 5 + 4] * t * t;
      if (v > add) add = v;
    }
  }
  return add;
}

// ------------------------------------------------------------------------------ per-cell stage

export const BOUNDARY_TYPES = ['none', 'collision', 'arc-cont', 'trench', 'arc-ocean', 'rift', 'ridge', 'transform'] as const;
export type BoundaryType = (typeof BOUNDARY_TYPES)[number];
const B_COLLISION = 1;
const B_ARC_CONT = 2;
const B_TRENCH = 3;
const B_ARC_OCEAN = 4;
const B_RIFT = 5;
const B_RIDGE = 6;
const B_TRANSFORM = 7;

export interface CellFields {
  plate: Int16Array;
  /** Signed distance to the continental edge (mesh units). */
  sd: Float32Array;
  frac: Float32Array;
  /** Nearest boundary's type (BOUNDARY_TYPES index) within reach, and the distance to it. */
  btype: Uint8Array;
  bdist: Float32Array;
  /** Boundary uplift (height units, before the ridge noise) and margin activity 0..1. */
  uplift: Float32Array;
  active: Float32Array;
}

/** Plates, crust and boundary uplift for every cell. */
export function cellStage(m: TectonicModel, mesh: Mesh): CellFields {
  const n = mesh.n;
  const sphere = m.domain.projection === 'sphere';
  const xyz = mesh.xyz;
  const plate = new Int16Array(n);
  const sd = new Float32Array(n);
  const frac = new Float32Array(n);
  const cs: CrustSample = { sd: 0, frac: 0, cont: 0 };
  for (let i = 0; i < n; i++) {
    const x = xyz[i * 3];
    const y = xyz[i * 3 + 1];
    const z = xyz[i * 3 + 2];
    plate[i] = plateAt(m, x, y, z);
    crustAt(m, x, y, z, cs);
    sd[i] = cs.sd;
    frac[i] = cs.frac;
  }
  // ---- boundary cells: relative motion, averaged over the cell's other-plate neighbours, then
  // smoothed ALONG the boundary - per-cell values flicker with the mesh, which striped the ranges.
  const conv = new Float32Array(n);
  const shear = new Float32Array(n);
  const otherCont = new Float32Array(n);
  const otherPlate = new Int16Array(n).fill(-1);
  const isB = new Uint8Array(n);
  const vi = new Float64Array(3);
  const vj = new Float64Array(3);
  for (let i = 0; i < n; i++) {
    const pi = plate[i];
    let cnt = 0;
    let cs0 = 0;
    let sh = 0;
    let oc = 0;
    const x = xyz[i * 3];
    const y = xyz[i * 3 + 1];
    const z = xyz[i * 3 + 2];
    for (let e = mesh.nbrOff[i]; e < mesh.nbrOff[i + 1]; e++) {
      const j = mesh.nbr[e];
      if (plate[j] === pi) continue;
      let nx = xyz[j * 3] - x;
      let ny = xyz[j * 3 + 1] - y;
      let nz = xyz[j * 3 + 2] - z;
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      nx /= l;
      ny /= l;
      nz /= l;
      plateVelocity(m.plates[pi], x, y, z, sphere, vi);
      plateVelocity(m.plates[plate[j]], x, y, z, sphere, vj);
      const rx = vj[0] - vi[0];
      const ry = vj[1] - vi[1];
      const rz = vj[2] - vi[2];
      const c = -(rx * nx + ry * ny + rz * nz);
      cs0 += c;
      sh += Math.sqrt(Math.max(0, rx * rx + ry * ry + rz * rz - c * c));
      if (sd[j] > 0) oc++;
      if (otherPlate[i] < 0 || plate[j] < otherPlate[i]) otherPlate[i] = plate[j];
      cnt++;
    }
    if (!cnt) continue;
    isB[i] = 1;
    conv[i] = cs0 / cnt;
    shear[i] = sh / cnt;
    otherCont[i] = oc / cnt;
  }
  const tmpC = new Float32Array(n);
  const tmpS = new Float32Array(n);
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 0; i < n; i++) {
      if (!isB[i]) continue;
      let c = conv[i];
      let s = shear[i];
      let k = 1;
      for (let e = mesh.nbrOff[i]; e < mesh.nbrOff[i + 1]; e++) {
        const j = mesh.nbr[e];
        if (!isB[j] || plate[j] !== plate[i]) continue;
        c += conv[j];
        s += shear[j];
        k++;
      }
      tmpC[i] = c / k;
      tmpS[i] = s / k;
    }
    for (let i = 0; i < n; i++) {
      if (!isB[i]) continue;
      conv[i] = tmpC[i];
      shear[i] = tmpS[i];
    }
  }
  const srcType = new Uint8Array(n);
  const srcStrength = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (!isB[i]) continue;
    const mine = sd[i] > 0;
    const other = otherCont[i] >= 0.5;
    const c = conv[i];
    const strength = Math.min(1, Math.max(0.35, Math.abs(c) / 0.7));
    let t: number;
    if (c > 0.12) {
      const a = plate[i];
      const b = otherPlate[i];
      if (mine && other) t = B_COLLISION;
      else if (mine) t = B_ARC_CONT;
      else if (other) t = B_TRENCH;
      // ocean meets ocean: one plate (by a hash of the pair) rides over the other
      else t = a > b === ((hash(Math.min(a, b), Math.max(a, b), m.settings.seed) & 1) === 1) ? B_ARC_OCEAN : B_TRENCH;
    } else if (c < -0.12) {
      t = mine ? B_RIFT : B_RIDGE;
    } else {
      t = B_TRANSFORM;
    }
    srcType[i] = t;
    srcStrength[i] = t === B_TRANSFORM ? Math.min(1, shear[i]) : strength;
  }
  // ---- carry each boundary inland (within its own plate) - multi-source Dijkstra
  const REACH = 0.3;
  const bdist = new Float32Array(n).fill(Infinity);
  const from = new Int32Array(n).fill(-1);
  const heap = new MinHeap(n);
  for (let i = 0; i < n; i++) {
    if (srcType[i]) {
      bdist[i] = 0;
      from[i] = i;
      heap.push(i, 0);
    }
  }
  while (heap.size) {
    const i = heap.pop();
    const di = bdist[i];
    for (let e = mesh.nbrOff[i]; e < mesh.nbrOff[i + 1]; e++) {
      const j = mesh.nbr[e];
      if (plate[j] !== plate[i]) continue;
      const dx = xyz[j * 3] - xyz[i * 3];
      const dy = xyz[j * 3 + 1] - xyz[i * 3 + 1];
      const dz = xyz[j * 3 + 2] - xyz[i * 3 + 2];
      const nd = di + Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (nd >= REACH || nd >= bdist[j]) continue;
      bdist[j] = nd;
      from[j] = from[i];
      heap.push(j, nd);
    }
  }
  const btype = new Uint8Array(n);
  const uplift = new Float32Array(n);
  const active = new Float32Array(n);
  const M = m.mountainScale;
  for (let i = 0; i < n; i++) {
    const src = from[i];
    if (src < 0) continue;
    const t = srcType[src];
    const s = srcStrength[src];
    const d = bdist[i];
    btype[i] = t;
    let u = 0;
    let a = 0;
    switch (t) {
      case B_COLLISION:
        u = 1.2 * M * s * bump(d / 0.15);
        a = bump(d / 0.16);
        break;
      case B_ARC_CONT:
        u = sd[i] > 0 ? 0.85 * M * s * bump((d - 0.035) / 0.055) : 0;
        a = bump(d / 0.12);
        break;
      case B_TRENCH:
        u = sd[i] > 0 ? 0.1 * M * s * bump(d / 0.05) : -0.45 * s * bump(d / 0.03);
        a = bump(d / 0.1);
        break;
      case B_ARC_OCEAN:
        u = 1.08 * s * bump((d - 0.025) / 0.022);
        a = bump(d / 0.08);
        break;
      case B_RIFT:
        // a raised rift shoulder with a valley down its middle (East Africa), not a cut to the sea
        u = 0.08 * bump(d / 0.09) - 0.07 * bump(d / 0.018);
        a = 0.35 * bump(d / 0.08);
        break;
      case B_RIDGE:
        u = 0.32 * bump(d / 0.07);
        a = 0.25 * bump(d / 0.06);
        break;
      case B_TRANSFORM:
        u = 0.08 * s * bump(d / 0.04);
        a = 0.3 * bump(d / 0.06);
        break;
    }
    uplift[i] = u;
    active[i] = a;
  }
  return { plate, sd, frac, btype, bdist, uplift, active };
}

/** Binary min-heap of cell indices by key; ties break by index (deterministic). */
class MinHeap {
  private ids: Int32Array;
  private keys: Float64Array;
  size = 0;
  constructor(cap: number) {
    this.ids = new Int32Array(Math.max(16, cap * 4));
    this.keys = new Float64Array(Math.max(16, cap * 4));
  }
  private less(a: number, b: number): boolean {
    return this.keys[a] < this.keys[b] || (this.keys[a] === this.keys[b] && this.ids[a] < this.ids[b]);
  }
  push(id: number, key: number): void {
    if (this.size === this.ids.length) {
      const ni = new Int32Array(this.size * 2);
      ni.set(this.ids);
      const nk = new Float64Array(this.size * 2);
      nk.set(this.keys);
      this.ids = ni;
      this.keys = nk;
    }
    let i = this.size++;
    this.ids[i] = id;
    this.keys[i] = key;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(i, p)) break;
      this.swap(i, p);
      i = p;
    }
  }
  pop(): number {
    const top = this.ids[0];
    this.size--;
    if (this.size > 0) {
      this.ids[0] = this.ids[this.size];
      this.keys[0] = this.keys[this.size];
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < this.size && this.less(l, m)) m = l;
        if (r < this.size && this.less(r, m)) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return top;
  }
  private swap(a: number, b: number): void {
    const ti = this.ids[a];
    this.ids[a] = this.ids[b];
    this.ids[b] = ti;
    const tk = this.keys[a];
    this.keys[a] = this.keys[b];
    this.keys[b] = tk;
  }
}

// ------------------------------------------------------------------------------ continuous height

/** The crust's own height (no boundaries): continental lowland rising gently inland, flat old
 * cores, shelves whose width depends on how active the margin is (RR1: passive coasts get wide
 * shelves and plains, active ones a narrow shelf and a steep drop), abyssal plains. */
export function crustHeight(m: TectonicModel, c: CrustSample, active: number, x: number, y: number, z: number): number {
  const zz = m.domain.projection === 'flat' ? 0.83 : z;
  if (c.sd > 0) {
    const inland = c.frac;
    // gentle rise, flattening on the old core (shield)
    const e = 1 - Math.min(1, inland / 0.35);
    const base = 0.03 + 0.17 * (1 - e * e);
    const relief = fbm3(x * 5, y * 5, zz * 5, 4, m.seeds.relief) * (0.05 * (1 - 0.6 * inland) + 0.015) + 0.035 * ridged3(x * 14, y * 14, zz * 14, 3, m.seeds.relief + 9) * (1 - 0.7 * inland);
    return base + relief;
  }
  const out = -c.sd;
  const shelfW = 0.008 + 0.05 * (1 - Math.min(1, active * 1.4));
  if (out < shelfW) return -0.03 - 0.03 * (out / shelfW);
  const slope = 0.05;
  const t = Math.min(1, (out - shelfW) / slope);
  const floor = -0.78 + 0.05 * fbm3(x * 4, y * 4, zz * 4, 3, m.seeds.relief + 3);
  return -0.06 + (floor + 0.06) * (t * t * (3 - 2 * t));
}

/** Old worn ranges inside a continent where cratons once met (RR1). */
export function sutureAt(m: TectonicModel, c: CrustSample, x: number, y: number, z: number): number {
  if (c.sd <= 0) return 0;
  const k = m.continents[c.cont];
  if (!k || !k.suture || c.frac > 0.8 || c.frac < 0.08) return 0;
  const d = k.sx * x + k.sy * y + k.sz * z - k.so;
  const b = bump(d / (0.035 * Math.max(0.5, k.r)));
  if (!b) return 0;
  return 0.26 * k.suture * b * bump((c.frac - 0.42) / 0.42);
}
