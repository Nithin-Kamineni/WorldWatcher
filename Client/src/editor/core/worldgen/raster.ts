/** Plan 12 S2 (NM3): from cells to pixels. Pure and seeded.
 *
 *   1. `heightGrid`: an equirect (globe) or plain (flat) grid of heights - the continuous crust,
 *      the cells' boundary uplift interpolated (inverse distance over the 4 nearest cells) and
 *      sharpened by ridged noise, old sutures, hotspot seamounts, a little detail noise.
 *   2. `solveSeaLevel`: the level whose AREA-weighted share of the grid above it is exactly the
 *      land % (rows weighted by cos latitude on a globe).
 *   3. `renderWorldTile`: one 512² tile of the land and elevation masks - the grid upsampled
 *      bilinearly (wrapping round the globe), plus fine noise from each pixel's own position (so
 *      any tile / worker split gives the same bytes), with an anti-aliased coast like landmass.ts.
 *
 * Heights are in 5 km units; elevation bytes are linear from the sea (0) to the highest point on
 * the grid (255), whose height in metres goes into doc.worldgen. */
import { cosT } from '../props/math';
import { nearestCells, pixelPoint, type Mesh, type MeshDomain } from './mesh';
import { renderLakeTile } from './water';
import { vnoise } from '../paint/materialGen';
import { crustAt, crustHeight, fbm3, hotspotAt, ridged3, sutureAt, type CellFields, type CrustSample, type TectonicModel } from './tectonics';

export interface HeightGrid {
  width: number;
  height: number;
  /** Heights, row-major. */
  h: Float32Array;
}

/** Interpolated per-cell fields + the continuous ones, for every grid pixel. */
export function heightGrid(m: TectonicModel, mesh: Mesh, cells: CellFields, gw: number, gh: number, onRow?: (row: number) => void): HeightGrid {
  const h = new Float32Array(gw * gh);
  const p = new Float64Array(3);
  const idx = new Int32Array(4);
  const d2 = new Float64Array(4);
  const c: CrustSample = { sd: 0, frac: 0, cont: 0 };
  const flat = m.domain.projection === 'flat';
  const eps = mesh.spacing * mesh.spacing * 0.05;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      pixelPoint(m.domain, gw, gh, x, y, p);
      h[y * gw + x] = heightAt(m, mesh, cells, p[0], p[1], p[2], idx, d2, c, flat, eps);
    }
    onRow?.(y);
  }
  return { width: gw, height: gh, h };
}

function heightAt(m: TectonicModel, mesh: Mesh, cells: CellFields, x: number, y: number, z: number, idx: Int32Array, d2: Float64Array, c: CrustSample, flat: boolean, eps: number): number {
  const f = nearestCells(mesh, x, y, z, 4, idx, d2);
  let ws = 0;
  let up = 0;
  let act = 0;
  for (let k = 0; k < f; k++) {
    const w = 1 / (d2[k] + eps);
    ws += w;
    up += w * cells.uplift[idx[k]];
    act += w * cells.active[idx[k]];
  }
  if (ws > 0) {
    up /= ws;
    act /= ws;
  }
  crustAt(m, x, y, z, c);
  const zz = flat ? 0.29 : z;
  let v = crustHeight(m, c, act, x, y, z);
  if (up > 0) {
    const r = ridged3(x * 9, y * 9, zz * 9, 4, m.seeds.ridge);
    const r2 = ridged3(x * 23 + 2.1, y * 23 + 7.3, zz * 23 + 4.4, 3, m.seeds.ridge + 3);
    v += up * (0.3 + 0.5 * r + 0.4 * r2 * r);
  } else {
    v += up;
  }
  const su = sutureAt(m, c, x, y, z);
  if (su > 0) v += su * (0.4 + 0.8 * ridged3(x * 11 + 4.4, y * 11 + 1.7, zz * 11 + 6.1, 3, m.seeds.ridge + 5));
  const hs = hotspotAt(m, x, y, z);
  if (hs > 0) v = Math.max(v, (c.sd > 0 ? v : -0.78) + hs);
  v += 0.018 * fbm3(x * 26, y * 26, zz * 26, 3, m.seeds.coast + 11) * (0.5 + m.settings.roughness);
  return v;
}

/** One sample of the whole height model at a point (queries). */
export function heightAtPoint(m: TectonicModel, mesh: Mesh, cells: CellFields, x: number, y: number, z: number): number {
  const c: CrustSample = { sd: 0, frac: 0, cont: 0 };
  return heightAt(m, mesh, cells, x, y, z, new Int32Array(4), new Float64Array(4), c, m.domain.projection === 'flat', mesh.spacing * mesh.spacing * 0.05);
}

/** Per-row area weights: cos(latitude) on a globe, 1 on a flat map. */
export function gridRowWeights(domain: MeshDomain, gh: number): Float64Array {
  const w = new Float64Array(gh);
  for (let y = 0; y < gh; y++) w[y] = domain.projection === 'sphere' ? cosT((0.5 - (y + 0.5) / gh) * 0.5) : 1;
  return w;
}

/** The sea level whose weighted share of the grid above it is `share` (0..1), by bisection. */
export function solveSeaLevel(g: HeightGrid, domain: MeshDomain, share: number): number {
  const rw = gridRowWeights(domain, g.height);
  let total = 0;
  for (let y = 0; y < g.height; y++) total += rw[y] * g.width;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < g.h.length; i++) {
    if (g.h[i] < lo) lo = g.h[i];
    if (g.h[i] > hi) hi = g.h[i];
  }
  const above = (level: number) => {
    let s = 0;
    for (let y = 0; y < g.height; y++) {
      let c = 0;
      for (let x = 0, o = y * g.width; x < g.width; x++) if (g.h[o + x] > level) c++;
      s += c * rw[y];
    }
    return s / total;
  };
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2;
    if (above(mid) > share) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export interface LandStats {
  /** Weighted land share 0..1. */
  land: number;
  /** Landmasses of at least `MAJOR_SHARE` of the land, largest first, as shares of the SURFACE. */
  masses: number[];
  /** Smaller pieces of land. */
  islands: number;
  /** Highest point, height units above the sea. */
  peak: number;
}

/** A landmass is "major" (a continent) when it holds at least this share of all land. */
export const MAJOR_SHARE = 0.04;

/** Land share, landmasses (8-connected, wrapping round a globe) and the peak. */
export function landStats(g: HeightGrid, domain: MeshDomain, sea: number): LandStats {
  const { width: w, height: h } = g;
  const rw = gridRowWeights(domain, h);
  const wrap = domain.projection === 'sphere';
  let total = 0;
  for (let y = 0; y < h; y++) total += rw[y] * w;
  const label = new Int32Array(w * h).fill(-1);
  const queue = new Int32Array(w * h);
  const areas: number[] = [];
  let peak = 0;
  let land = 0;
  for (let i = 0; i < w * h; i++) {
    const v = g.h[i] - sea;
    if (v > peak) peak = v;
    if (v <= 0 || label[i] >= 0) continue;
    const id = areas.length;
    let area = 0;
    let qh = 0;
    let qt = 0;
    queue[qt++] = i;
    label[i] = id;
    while (qh < qt) {
      const j = queue[qh++];
      const jy = (j / w) | 0;
      const jx = j - jy * w;
      area += rw[jy];
      for (let dy = -1; dy <= 1; dy++) {
        const ny = jy + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          let nx = jx + dx;
          if (nx < 0 || nx >= w) {
            if (!wrap) continue;
            nx = (nx + w) % w;
          }
          const k = ny * w + nx;
          if (label[k] >= 0 || g.h[k] <= sea) continue;
          label[k] = id;
          queue[qt++] = k;
        }
      }
    }
    areas.push(area / total);
    land += area;
  }
  const landShare = land / total;
  areas.sort((a, b) => b - a);
  const masses = areas.filter((a) => a >= MAJOR_SHARE * landShare);
  return { land: landShare, masses, islands: areas.length - masses.length, peak };
}

// ------------------------------------------------------------------------------ tiles

export interface WorldMaskGrid {
  /** Mask px of the land / elevation layers. */
  gridW: number;
  gridH: number;
  tileSize: number;
  tilesX: number;
  tilesY: number;
}

export interface WorldTile {
  key: number;
  /** null = all sea. */
  land: Uint8Array | null;
  /** null = flat (all zero). */
  elev: Uint8Array | null;
  /** S3: lake water for the freshwater mask; null = none. */
  fresh?: Uint8Array | null;
  /** S4: biome paint, one R8 weight tile per Biomes-layer slot (BIOME_MATERIALS order); null = none. */
  paint?: Array<Uint8Array | null>;
  /** Byte sum of the land coverage inside the map, weighted by row (cos latitude on a globe). */
  weighted: number;
}

export interface TileInputs {
  domain: MeshDomain;
  grid: HeightGrid;
  sea: number;
  /** Height units above the sea that map to elevation 255. */
  peak: number;
  roughness: number;
  seed: number;
  /** S3: the lake field (water.ts `lakeField`) - fills WorldTile.fresh. */
  lakes?: { width: number; height: number; d: Float32Array };
  /** S4: biome paint weights at grid size (biomes.ts `BiomeResult.paint`): `planes` planes of
   * width x height - fills WorldTile.paint. */
  paint?: { width: number; height: number; planes: number; w: Uint8Array };
}

export function tileInputsOf(domain: MeshDomain, grid: HeightGrid, sea: number, peak: number, s: { roughness: number; seed: number }): TileInputs {
  return { domain, grid, sea, peak, roughness: s.roughness, seed: s.seed };
}

/** One tile of the land + elevation masks. */
export function renderWorldTile(t: TileInputs, mg: WorldMaskGrid, tx: number, ty: number): WorldTile {
  const ts = mg.tileSize;
  const x0 = tx * ts;
  const y0 = ty * ts;
  const w = Math.min(ts, mg.gridW - x0);
  const h = Math.min(ts, mg.gridH - y0);
  // heights with a 1 px margin, for the coast's gradient
  const W = w + 2;
  const H = h + 2;
  const hh = new Float64Array(W * H);
  const sphere = t.domain.projection === 'sphere';
  const G = t.grid;
  const sx = G.width / mg.gridW;
  const sy = G.height / mg.gridH;
  const p = new Float64Array(3);
  const fineAmp = 0.011 * (0.5 + t.roughness);
  const seed = (t.seed ^ 0x7f4a7c15) | 0;
  for (let j = 0; j < H; j++) {
    let my = y0 + j - 1;
    if (my < 0) my = 0;
    if (my >= mg.gridH) my = mg.gridH - 1;
    const gyf = Math.min(G.height - 1, Math.max(0, (my + 0.5) * sy - 0.5));
    const gy0 = Math.floor(gyf);
    const gy1 = Math.min(G.height - 1, gy0 + 1);
    const fy = gyf - gy0;
    for (let i = 0; i < W; i++) {
      let mx = x0 + i - 1;
      if (sphere) mx = ((mx % mg.gridW) + mg.gridW) % mg.gridW;
      else if (mx < 0) mx = 0;
      else if (mx >= mg.gridW) mx = mg.gridW - 1;
      let gxf = (mx + 0.5) * sx - 0.5;
      let gx0: number;
      let gx1: number;
      if (sphere) {
        gxf = gxf < 0 ? gxf + G.width : gxf;
        gx0 = Math.floor(gxf);
        gx1 = gx0 + 1 >= G.width ? 0 : gx0 + 1;
        if (gx0 >= G.width) gx0 = 0;
      } else {
        gxf = Math.min(G.width - 1, Math.max(0, gxf));
        gx0 = Math.floor(gxf);
        gx1 = Math.min(G.width - 1, gx0 + 1);
      }
      const fx = gxf - Math.floor(gxf);
      const a = G.h[gy0 * G.width + gx0];
      const b = G.h[gy0 * G.width + gx1];
      const c = G.h[gy1 * G.width + gx0];
      const d = G.h[gy1 * G.width + gx1];
      let v = a + (b - a) * fx + (c - a + (a - b + d - c) * fx) * fy;
      // fine detail only near the coast, where it shows (and where it costs)
      const dv = v - t.sea;
      if (dv < 0.06 && dv > -0.06) {
        pixelPoint(t.domain, mg.gridW, mg.gridH, mx, my, p);
        const zz = sphere ? p[2] : 0.47;
        v += fineAmp * fbm3(p[0] * 90, p[1] * 90, zz * 90, 2, seed);
      }
      hh[j * W + i] = v;
    }
  }
  const land = new Uint8Array(ts * ts);
  const elev = new Uint8Array(ts * ts);
  let anyLand = false;
  let anyElev = false;
  let weighted = 0;
  const k = 255 / (t.peak > 1e-6 ? t.peak : 1);
  for (let j = 0; j < h; j++) {
    const rowW = sphere ? cosT((0.5 - (y0 + j + 0.5) / mg.gridH) * 0.5) : 1;
    let rowSum = 0;
    for (let i = 0; i < w; i++) {
      const o = (j + 1) * W + (i + 1);
      const v = hh[o] - t.sea;
      const gx = (hh[o + 1] - hh[o - 1]) * 0.5;
      const gy = (hh[o + W] - hh[o - W]) * 0.5;
      const g = Math.sqrt(gx * gx + gy * gy) * 1.5;
      let a: number;
      if (g < 1e-9) a = v > 0 ? 1 : 0;
      else a = 0.5 + v / g;
      const byte = a <= 0 ? 0 : a >= 1 ? 255 : Math.round(a * 255);
      const q = j * ts + i;
      land[q] = byte;
      rowSum += byte;
      if (byte) anyLand = true;
      if (v > 0) {
        const e = Math.round(v * k);
        const eb = e > 255 ? 255 : e < 0 ? 0 : e;
        elev[q] = eb;
        if (eb) anyElev = true;
      }
    }
    weighted += rowSum * rowW;
  }
  const fresh = t.lakes ? renderLakeTile(t.lakes, sphere, mg.gridW, mg.gridH, ts, tx, ty) : undefined;
  const paint = t.paint && anyLand ? renderPaintTile(t.paint, land, sphere, mg, tx, ty, t.seed) : undefined;
  return { key: ty * 65536 + tx, land: anyLand ? land : null, elev: anyElev ? elev : null, weighted, ...(fresh !== undefined ? { fresh } : {}), ...(paint ? { paint } : {}) };
}

/** S4: one tile of every Biomes-layer slot. The grid's weights upsampled bilinearly; where biomes
 * MIX (a weight strictly between 0 and 255) each is nudged by its own two-octave value noise from
 * the pixel's whole-map position (periodic round a globe), then the slots are renormalised - so
 * belts break into patches at mask scale and any tile / worker split gives the same bytes. Only
 * land px are written (the layer clips to land when drawn anyway). */
export function renderPaintTile(p: NonNullable<TileInputs['paint']>, land: Uint8Array, sphere: boolean, mg: WorldMaskGrid, tx: number, ty: number, seed: number): Array<Uint8Array | null> {
  const ts = mg.tileSize;
  const x0 = tx * ts;
  const y0 = ty * ts;
  const w = Math.min(ts, mg.gridW - x0);
  const h = Math.min(ts, mg.gridH - y0);
  const P = p.planes;
  const G = p.width * p.height;
  const out: Array<Uint8Array | null> = new Array(P).fill(null);
  const sx = p.width / mg.gridW;
  const sy = p.height / mg.gridH;
  const period = sphere ? Math.max(4, Math.round(mg.gridW / 28)) : 1 << 16;
  const lat = period / mg.gridW;
  const wv = new Float64Array(P);
  const nseed = (seed ^ 0x2b10e5) | 0;
  for (let j = 0; j < h; j++) {
    const my = y0 + j;
    const gyf = Math.min(p.height - 1, Math.max(0, (my + 0.5) * sy - 0.5));
    const gy0 = Math.floor(gyf);
    const gy1 = Math.min(p.height - 1, gy0 + 1);
    const fy = gyf - gy0;
    for (let i = 0; i < w; i++) {
      const q = j * ts + i;
      if (!land[q]) continue;
      const mx = x0 + i;
      let gxf = (mx + 0.5) * sx - 0.5;
      let gx0: number;
      let gx1: number;
      if (sphere) {
        gxf = gxf < 0 ? gxf + p.width : gxf;
        gx0 = Math.floor(gxf);
        if (gx0 >= p.width) gx0 = 0;
        gx1 = gx0 + 1 >= p.width ? 0 : gx0 + 1;
      } else {
        gxf = Math.min(p.width - 1, Math.max(0, gxf));
        gx0 = Math.floor(gxf);
        gx1 = Math.min(p.width - 1, gx0 + 1);
      }
      const fx = gxf - Math.floor(gxf);
      const a0 = gy0 * p.width + gx0;
      const a1 = gy0 * p.width + gx1;
      const a2 = gy1 * p.width + gx0;
      const a3 = gy1 * p.width + gx1;
      let sum = 0;
      let mixed = false;
      for (let m = 0; m < P; m++) {
        const o = m * G;
        const a = p.w[o + a0];
        const b = p.w[o + a1];
        const c = p.w[o + a2];
        const d = p.w[o + a3];
        const v = a + (b - a) * fx + (c - a + (a - b + d - c) * fx) * fy;
        wv[m] = v;
        sum += v;
        if (v > 0.5 && v < 254.5) mixed = true;
      }
      if (sum <= 0) continue;
      if (mixed) {
        sum = 0;
        const lx = mx * lat;
        const ly = my * lat;
        for (let m = 0; m < P; m++) {
          if (wv[m] <= 0) continue;
          const nz = 0.65 * vnoise(lx, ly, period, nseed + m * 101) + 0.35 * vnoise(lx * 4, ly * 4, period * 4, nseed + m * 101 + 7);
          const k = 0.25 + 1.5 * nz;
          wv[m] *= k * k;
          sum += wv[m];
        }
        if (sum <= 0) continue;
      }
      const scale = 255 / sum;
      for (let m = 0; m < P; m++) {
        const v = Math.round(wv[m] * scale);
        if (v <= 0) continue;
        let t = out[m];
        if (!t) t = out[m] = new Uint8Array(ts * ts);
        t[q] = v > 255 ? 255 : v;
      }
    }
  }
  return out;
}
