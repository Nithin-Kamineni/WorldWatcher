/** Plan 12 S2 (NM3): the world engine's cell mesh. Pure, seeded, no DOM.
 *
 * A globe is N points spread evenly over the unit sphere (a Fibonacci sphere - every cell has the
 * same area, so a land share is a plain count); a flat map is a jittered grid over a rectangle
 * whose AREA equals the sphere's (4π), so "9 plates" means plates of the same size on either.
 * Neighbours are each point's 6 nearest, made symmetric - for these near-uniform point sets that
 * is the Delaunay graph near enough for flood fills and boundary tests, without a hull.
 *
 * DETERMINISM. Only + - * /, Math.sqrt (IEEE correctly rounded), floor and imul, and props/math's
 * polynomial sin / cos - the same bytes on every engine. Ties break by index.
 *
 * The bucket grid also answers "nearest cells to this point" for rasterising and queries. */
import { cosT, sinT } from '../props/math';
import type { WorldProjection } from './settings';

/** Golden angle in turns (1 - 1/φ). */
const GOLDEN_TURNS = 0.3819660112501051;

export interface MeshDomain {
  projection: WorldProjection;
  /** Flat maps: width / height of the canvas (globe: 2). */
  aspect: number;
  /** Flat maps: the rectangle's size in mesh units (area 4π). Globe: 2 x 2 (the cube round it). */
  width: number;
  height: number;
}

export function meshDomain(projection: WorldProjection, aspect: number): MeshDomain {
  if (projection === 'sphere') return { projection, aspect: 2, width: 2, height: 2 };
  const a = Math.min(8, Math.max(0.125, aspect || 1));
  const FOUR_PI = 12.566370614359172;
  return { projection, aspect: a, width: Math.sqrt(FOUR_PI * a), height: Math.sqrt(FOUR_PI / a) };
}

export interface Mesh {
  domain: MeshDomain;
  n: number;
  /** x, y, z per cell (z = 0 on a flat map). */
  xyz: Float64Array;
  /** CSR adjacency: neighbours of i are nbr[nbrOff[i] .. nbrOff[i + 1]). */
  nbrOff: Int32Array;
  nbr: Int32Array;
  /** Mean distance between neighbouring cells, mesh units. */
  spacing: number;
  grid: BucketGrid;
}

export interface BucketGrid {
  minX: number;
  minY: number;
  minZ: number;
  size: number;
  gx: number;
  gy: number;
  gz: number;
  /** start[b] .. start[b + 1] index `items` for bucket b. */
  start: Int32Array;
  items: Int32Array;
}

function hash(a: number, b: number, seed: number): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
const unit = (a: number, b: number, seed: number) => hash(a, b, seed) / 4294967296;

/** Cell positions. The sphere ignores `seed` (a Fibonacci sphere is already irregular enough once
 * plates and noise are on it); the flat grid jitters by it. */
export function meshPoints(domain: MeshDomain, n: number, seed: number): Float64Array {
  if (domain.projection === 'sphere') {
    const xyz = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
      const z = 1 - (2 * i + 1) / n;
      const r = Math.sqrt(Math.max(0, 1 - z * z));
      const t = i * GOLDEN_TURNS;
      const th = t - Math.floor(t);
      xyz[i * 3] = r * cosT(th);
      xyz[i * 3 + 1] = r * sinT(th);
      xyz[i * 3 + 2] = z;
    }
    return xyz;
  }
  const cols = Math.max(2, Math.round(Math.sqrt(n * domain.aspect)));
  const rows = Math.max(2, Math.round(n / cols));
  const cw = domain.width / cols;
  const ch = domain.height / rows;
  const xyz = new Float64Array(cols * rows * 3);
  let i = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      // Offset every other row by half a cell (a near-hex lattice), then jitter.
      const jx = (unit(x, y, seed ^ 0x51) - 0.5) * 0.6;
      const jy = (unit(x, y, seed ^ 0xa7) - 0.5) * 0.6;
      const ox = y & 1 ? 0.25 : -0.25;
      xyz[i * 3] = Math.min(domain.width - 1e-9, Math.max(0, (x + 0.5 + ox + jx * 0.5) * cw));
      xyz[i * 3 + 1] = Math.min(domain.height - 1e-9, Math.max(0, (y + 0.5 + jy) * ch));
      xyz[i * 3 + 2] = 0;
      i++;
    }
  }
  return xyz;
}

export function buildBuckets(xyz: Float64Array, domain: MeshDomain, size: number): BucketGrid {
  const n = xyz.length / 3;
  const sphere = domain.projection === 'sphere';
  const minX = sphere ? -1 : 0;
  const minY = sphere ? -1 : 0;
  const minZ = sphere ? -1 : 0;
  const gx = Math.max(1, Math.ceil((sphere ? 2 : domain.width) / size));
  const gy = Math.max(1, Math.ceil((sphere ? 2 : domain.height) / size));
  const gz = sphere ? gx : 1;
  const cells = gx * gy * gz;
  const start = new Int32Array(cells + 1);
  const key = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const b = bucketOf(xyz[i * 3], xyz[i * 3 + 1], xyz[i * 3 + 2], minX, minY, minZ, size, gx, gy, gz);
    key[i] = b;
    start[b + 1]++;
  }
  for (let b = 0; b < cells; b++) start[b + 1] += start[b];
  const fill = start.slice(0, cells);
  const items = new Int32Array(n);
  for (let i = 0; i < n; i++) items[fill[key[i]]++] = i;
  return { minX, minY, minZ, size, gx, gy, gz, start, items };
}

function bucketOf(x: number, y: number, z: number, minX: number, minY: number, minZ: number, size: number, gx: number, gy: number, gz: number): number {
  const bx = Math.min(gx - 1, Math.max(0, Math.floor((x - minX) / size)));
  const by = Math.min(gy - 1, Math.max(0, Math.floor((y - minY) / size)));
  const bz = Math.min(gz - 1, Math.max(0, Math.floor((z - minZ) / size)));
  return (bz * gy + by) * gx + bx;
}

/** The `k` nearest cells to (x, y, z) among the 27 (flat: 9) buckets round it, nearest first.
 * Writes indices to `outIdx` and squared distances to `outD2`; returns how many were found. */
export function nearestCells(mesh: Pick<Mesh, 'xyz' | 'grid'>, x: number, y: number, z: number, k: number, outIdx: Int32Array, outD2: Float64Array, skip = -1): number {
  const g = mesh.grid;
  const xyz = mesh.xyz;
  const bx = Math.min(g.gx - 1, Math.max(0, Math.floor((x - g.minX) / g.size)));
  const by = Math.min(g.gy - 1, Math.max(0, Math.floor((y - g.minY) / g.size)));
  const bz = Math.min(g.gz - 1, Math.max(0, Math.floor((z - g.minZ) / g.size)));
  let found = 0;
  const z0 = Math.max(0, bz - 1);
  const z1 = Math.min(g.gz - 1, bz + 1);
  const y0 = Math.max(0, by - 1);
  const y1 = Math.min(g.gy - 1, by + 1);
  const x0 = Math.max(0, bx - 1);
  const x1 = Math.min(g.gx - 1, bx + 1);
  for (let cz = z0; cz <= z1; cz++) {
    for (let cy = y0; cy <= y1; cy++) {
      const row = (cz * g.gy + cy) * g.gx;
      for (let cx = x0; cx <= x1; cx++) {
        const b = row + cx;
        for (let s = g.start[b], e = g.start[b + 1]; s < e; s++) {
          const j = g.items[s];
          if (j === skip) continue;
          const dx = xyz[j * 3] - x;
          const dy = xyz[j * 3 + 1] - y;
          const dz = xyz[j * 3 + 2] - z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (found === k && (d2 > outD2[k - 1] || (d2 === outD2[k - 1] && j > outIdx[k - 1]))) continue;
          // insertion sort, ties by index
          let p = found < k ? found++ : k - 1;
          while (p > 0 && (outD2[p - 1] > d2 || (outD2[p - 1] === d2 && outIdx[p - 1] > j))) {
            outD2[p] = outD2[p - 1];
            outIdx[p] = outIdx[p - 1];
            p--;
          }
          outD2[p] = d2;
          outIdx[p] = j;
        }
      }
    }
  }
  return found;
}

/** The whole mesh: points, buckets, symmetric 6-nearest adjacency. */
export function buildMesh(domain: MeshDomain, n: number, seed: number): Mesh {
  const xyz = meshPoints(domain, n, seed);
  const count = xyz.length / 3;
  const area = 12.566370614359172;
  const spacing = Math.sqrt(area / count) * 1.0746; // hex lattice neighbour distance for that density
  const grid = buildBuckets(xyz, domain, spacing * 1.6);
  const K = 6;
  const idx = new Int32Array(K);
  const d2 = new Float64Array(K);
  // Directed k-nearest edges, then symmetrise: count, then fill, then dedupe per row.
  const directed = new Int32Array(count * K).fill(-1);
  const deg = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const f = nearestCells({ xyz, grid }, xyz[i * 3], xyz[i * 3 + 1], xyz[i * 3 + 2], K, idx, d2, i);
    for (let m = 0; m < f; m++) {
      directed[i * K + m] = idx[m];
      deg[i]++;
      deg[idx[m]]++;
    }
  }
  const off = new Int32Array(count + 1);
  for (let i = 0; i < count; i++) off[i + 1] = off[i] + deg[i];
  const tmp = new Int32Array(off[count]);
  const fill = off.slice(0, count);
  for (let i = 0; i < count; i++) {
    for (let m = 0; m < K; m++) {
      const j = directed[i * K + m];
      if (j < 0) continue;
      tmp[fill[i]++] = j;
      tmp[fill[j]++] = i;
    }
  }
  const nbrOff = new Int32Array(count + 1);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const row = Array.from(tmp.subarray(off[i], off[i + 1])).sort((a, b) => a - b);
    let last = -1;
    for (const j of row) {
      if (j !== last) out.push(j);
      last = j;
    }
    nbrOff[i + 1] = out.length;
  }
  return { domain, n: count, xyz, nbrOff, nbr: Int32Array.from(out), spacing, grid };
}

/** A grid pixel's point in mesh units: equirect on the globe (row = latitude, column = longitude,
 * whole-map position so any split agrees), the plain rectangle on a flat map. */
export function pixelPoint(domain: MeshDomain, gw: number, gh: number, px: number, py: number, out: Float64Array): void {
  if (domain.projection === 'sphere') {
    const lat = (0.5 - (py + 0.5) / gh) * 0.5;
    const lon = (px + 0.5) / gw - 0.5;
    const c = cosT(lat);
    out[0] = c * cosT(lon);
    out[1] = c * sinT(lon);
    out[2] = sinT(lat);
  } else {
    out[0] = ((px + 0.5) / gw) * domain.width;
    out[1] = ((py + 0.5) / gh) * domain.height;
    out[2] = 0;
  }
}

/** Image px of a mesh point on a W x H canvas (features; rounded to 0.1 px). */
export function pointToImage(domain: MeshDomain, x: number, y: number, z: number, W: number, H: number): { x: number; y: number; lon?: number; lat?: number } {
  const r = (v: number) => Math.round(v * 10) / 10;
  if (domain.projection === 'sphere') {
    const lon = Math.atan2(y, x) / (2 * Math.PI); // turns, -0.5..0.5
    const lat = Math.asin(Math.max(-1, Math.min(1, z))) / (2 * Math.PI); // turns, -0.25..0.25
    return { x: r((lon + 0.5) * W), y: r((0.5 - lat * 2) * H), lon: Math.round(lon * 3600) / 10, lat: Math.round(lat * 3600) / 10 };
  }
  return { x: r((x / domain.width) * W), y: r((y / domain.height) * H) };
}
