/** "From context" children (Plan 12 S5, background page section 6, zoom > 64x - a world map ->
 * a city). The parent shows the child as a dot, so nothing is resampled: the SETTING comes down
 * instead, and a site is made to match it.
 *
 *   1. `siteContext` reads the parent at the spot - land / elevation / freshwater stores (the open
 *      editor's live ones, through a `ParentSampler`), territories containing the point, paths
 *      passing near, recorded rivers near it, the Biomes paint layer - and returns a small
 *      JSON-safe record. It is kept in `doc.parent.context` (the card and later stages read it).
 *   2. The site builders turn that record into the child's land (sea on the side the coast faces,
 *      with a noisy natural coastline across the canvas), a river through it along its flow
 *      direction (a recorded river with the PARENT river's id, so the name carries - R9), and a
 *      flat-ish elevation at the parent's height.
 *
 * Bearings are degrees clockwise from north (up the map), integers. The builders follow the
 * procgen rules (integer hashes, every px from its whole-child position: tile splits are
 * byte-identical; golden in `siteContext.test.ts`). Pure. */
import { tileKey } from '../../../engine/maskTiles';
import type { FeatureNames } from '../document/featureNames';
import type { RiverItem } from '../document/rivers';
import type { PathItem, RegionItem } from '../document/vector';
import { BIOME_MATERIALS } from '../worldgen/biomes';
import { fbm, hash3 } from './childDetail';

export interface SiteContext {
  coast: { present: boolean; facingDeg?: number };
  river: { present: boolean; id?: string; name?: string; flowDeg?: number };
  heightM: number;
  slopeDeg: number;
  biome?: string;
  territory?: { name: string; factionId?: string };
  /** Bearings (from the site outward) of the roads / paths that pass the spot. */
  roads: number[];
}

/** Reads of the parent's raster stores in PARENT IMAGE px. Missing reads 0. */
export interface ParentSampler {
  land(x: number, y: number): number;
  elevation?(x: number, y: number): number;
  freshwater?(x: number, y: number): number;
  /** The Biomes layer's per-material weights (BIOME_MATERIALS order), or null when none. */
  biomeWeights?(x: number, y: number): number[] | null;
}

export interface SiteContextInput {
  at: { x: number; y: number };
  sampler: ParentSampler;
  regions: readonly RegionItem[];
  paths: readonly PathItem[];
  rivers?: readonly RiverItem[];
  featureNames?: FeatureNames;
  /** Elevation byte 255 in metres (doc.worldgen.elevationPeakM); absent = 5000. */
  elevationPeakM?: number;
  /** Parent km per px (slope; "a few km"); null = unknown (slope 0, radius in px only). */
  kmPerPx: number | null;
}

const D2R = Math.PI / 180;
const bearing = (dx: number, dy: number) => ((Math.round(Math.atan2(dx, -dy) / D2R) % 360) + 360) % 360;

/** A minimal store reader: an R8 / RGBA tile source at `scale` mask px per image px. */
export function tileSampler(tiles: { getTileByKey(k: number): Uint8Array | undefined }, scale: number, tileSize: number, maskW: number, maskH: number, wrapX = false): (x: number, y: number) => number {
  return (x, y) => {
    let mx = Math.floor(x * scale);
    const my = Math.floor(y * scale);
    if (wrapX) mx = ((mx % maskW) + maskW) % maskW;
    if (mx < 0 || my < 0 || mx >= maskW || my >= maskH) return 0;
    const t = tiles.getTileByKey(tileKey(Math.floor(mx / tileSize), Math.floor(my / tileSize)));
    return t ? t[(my % tileSize) * tileSize + (mx % tileSize)] : 0;
  };
}

function pointInPolygon(x: number, y: number, pts: readonly number[]): boolean {
  let inside = false;
  const n = pts.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = pts[i * 2];
    const yi = pts[i * 2 + 1];
    const xj = pts[j * 2];
    const yj = pts[j * 2 + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Nearest point of a polyline: distance, segment index and t along it. */
function nearestOnPolyline(x: number, y: number, pts: readonly number[]): { d: number; seg: number; t: number } {
  let best = { d: Infinity, seg: -1, t: 0 };
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const ax = pts[i];
    const ay = pts[i + 1];
    const dx = pts[i + 2] - ax;
    const dy = pts[i + 3] - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
    const d = Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
    if (d < best.d) best = { d, seg: i / 2, t };
  }
  return best;
}

/** Read the setting at `at`. */
export function siteContext(input: SiteContextInput): SiteContext {
  const { at, sampler: s } = input;
  // "A few km" in parent px, never under 3 px (a world map is ~5 km a px).
  const R = Math.max(3, input.kmPerPx ? 8 / input.kmPerPx : 3);

  // Coast: a ring of samples; the water ones point to the sea.
  let wx = 0;
  let wy = 0;
  let water = 0;
  let total = 0;
  for (const r of [R * 0.5, R, R * 2]) {
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * 2 * Math.PI;
      const dx = Math.sin(a);
      const dy = -Math.cos(a);
      total++;
      if (s.land(at.x + dx * r, at.y + dy * r) < 128) {
        water++;
        wx += dx;
        wy += dy;
      }
    }
  }
  const coast: SiteContext['coast'] = water > 0 && water < total && Math.hypot(wx, wy) > 1e-6 ? { present: true, facingDeg: bearing(wx, wy) } : { present: false };

  // River: a recorded one first (it has an id, so a name), else any freshwater close by.
  let river: SiteContext['river'] = { present: false };
  let bestD = R * 2;
  for (const item of input.rivers ?? []) {
    const near = nearestOnPolyline(at.x, at.y, item.points);
    if (near.seg < 0 || near.d > Math.max(bestD, item.width)) continue;
    bestD = near.d;
    const i = near.seg * 2;
    const name = input.featureNames?.[item.id]?.name;
    river = { present: true, id: item.id, ...(name ? { name } : {}), flowDeg: bearing(item.points[i + 2] - item.points[i], item.points[i + 3] - item.points[i + 1]) };
  }
  if (!river.present && s.freshwater) {
    for (let i = 0; i < 16 && !river.present; i++) {
      const a = (i / 16) * 2 * Math.PI;
      if (s.freshwater(at.x + Math.sin(a) * R, at.y - Math.cos(a) * R) >= 128 || s.freshwater(at.x, at.y) >= 128) river = { present: true };
    }
  }

  // Height and slope.
  const peak = input.elevationPeakM && input.elevationPeakM > 0 ? input.elevationPeakM : 5000;
  const onLand = s.land(at.x, at.y) >= 128;
  const elev = s.elevation;
  const hAt = (x: number, y: number) => (elev ? (elev(x, y) / 255) * peak : 0);
  const heightM = onLand ? Math.round(hAt(at.x, at.y)) : 0;
  let slopeDeg = 0;
  if (elev && input.kmPerPx) {
    const run = 2 * R * input.kmPerPx * 1000;
    const gx = (hAt(at.x + R, at.y) - hAt(at.x - R, at.y)) / run;
    const gy = (hAt(at.x, at.y + R) - hAt(at.x, at.y - R)) / run;
    slopeDeg = Math.round((Math.atan(Math.hypot(gx, gy)) / D2R) * 10) / 10;
  }

  // Biome: the heaviest material of the Biomes paint.
  let biome: string | undefined;
  const w = s.biomeWeights?.(at.x, at.y);
  if (w) {
    let bi = -1;
    let bw = 0;
    for (let i = 0; i < w.length; i++)
      if (w[i] > bw) {
        bw = w[i];
        bi = i;
      }
    if (bi >= 0 && bi < BIOME_MATERIALS.length) biome = BIOME_MATERIALS[bi];
  }

  // Territory: the last (topmost) one containing the spot.
  let territory: SiteContext['territory'];
  for (const r of input.regions) {
    if (r.points.length < 6 || !pointInPolygon(at.x, at.y, r.points)) continue;
    territory = { name: r.name ?? '', ...(r.factionId ? { factionId: r.factionId } : {}) };
  }

  // Roads: every path passing within reach, each way it leaves the spot.
  const roads: number[] = [];
  const addBearing = (b: number) => {
    if (!roads.some((o) => Math.abs(((o - b + 540) % 360) - 180) < 15)) roads.push(b);
  };
  for (const p of input.paths) {
    const near = nearestOnPolyline(at.x, at.y, p.points);
    if (near.seg < 0 || near.d > R * 1.5) continue;
    const i = near.seg * 2;
    const dx = p.points[i + 2] - p.points[i];
    const dy = p.points[i + 3] - p.points[i + 1];
    const lastSeg = p.points.length / 2 - 2;
    const atStart = !p.closed && near.seg === 0 && near.t <= 0;
    const atEnd = !p.closed && near.seg === lastSeg && near.t >= 1;
    if (!atEnd) addBearing(bearing(dx, dy));
    if (!atStart) addBearing(bearing(-dx, -dy));
  }
  roads.sort((a, b) => a - b);

  return { coast, river, heightM, slopeDeg, ...(biome ? { biome } : {}), ...(territory ? { territory } : {}), roads };
}

/** Back from the stored JSON (doc.parent.context), defensively. */
export function readSiteContext(raw: unknown): SiteContext | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<SiteContext>;
  if (!r.coast || !r.river) return null;
  return {
    coast: { present: !!r.coast.present, ...(typeof r.coast.facingDeg === 'number' ? { facingDeg: r.coast.facingDeg } : {}) },
    river: { present: !!r.river.present, ...(typeof r.river.id === 'string' ? { id: r.river.id } : {}), ...(typeof r.river.name === 'string' ? { name: r.river.name } : {}), ...(typeof r.river.flowDeg === 'number' ? { flowDeg: r.river.flowDeg } : {}) },
    heightM: typeof r.heightM === 'number' ? r.heightM : 0,
    slopeDeg: typeof r.slopeDeg === 'number' ? r.slopeDeg : 0,
    ...(typeof r.biome === 'string' ? { biome: r.biome } : {}),
    ...(r.territory && typeof r.territory.name === 'string' ? { territory: { name: r.territory.name, ...(r.territory.factionId ? { factionId: r.territory.factionId } : {}) } } : {}),
    roads: Array.isArray(r.roads) ? r.roads.filter((b): b is number => typeof b === 'number') : [],
  };
}

// ------------------------------------------------------------------------------ the site

export interface SiteGeometry {
  /** Child canvas, image px. */
  width: number;
  height: number;
  /** Mask px per image px of the land / elevation / freshwater stores. */
  scale: number;
  tileSize: number;
  seed: number;
}

const COAST_SALT = 0x0c0a5700;
const ELEV_SALT = 0x0e1e0a00;

/** Signed distance (image px, + = sea) of a child image point from the site's coastline. */
function coastDistance(ctx: SiteContext, g: SiteGeometry, x: number, y: number): number {
  const a = (ctx.coast.facingDeg ?? 0) * D2R;
  const fx = Math.sin(a);
  const fy = -Math.cos(a);
  const short = Math.min(g.width, g.height);
  const px = x - g.width / 2;
  const py = y - g.height / 2;
  const across = px * fx + py * fy; // towards the sea
  const along = -px * fy + py * fx;
  const cell = Math.max(16, Math.floor(short * 0.18));
  // A coastline that wanders (1D along the shore) plus a little 2D raggedness.
  const wander = fbm(along, 0, cell, 4, (g.seed ^ COAST_SALT) | 0) * short * 0.09;
  const ragged = fbm(x, y, Math.max(8, Math.floor(cell / 4)), 3, (g.seed ^ (COAST_SALT + 1)) | 0) * short * 0.02;
  return across - short * 0.28 + wander + ragged;
}

/** The site's land tile at `key` (R8), or null when it is all sea. No coast = all land. */
export function siteLandTile(ctx: SiteContext, g: SiteGeometry, key: number): Uint8Array | null {
  const ts = g.tileSize;
  const tx = key % 65536;
  const ty = Math.floor(key / 65536);
  const maskW = Math.ceil(g.width * g.scale);
  const maskH = Math.ceil(g.height * g.scale);
  const t = new Uint8Array(ts * ts);
  let any = false;
  for (let y = 0; y < ts; y++) {
    const my = ty * ts + y;
    if (my >= maskH) break;
    for (let x = 0; x < ts; x++) {
      const mx = tx * ts + x;
      if (mx >= maskW) break;
      let v = 255;
      if (ctx.coast.present) {
        const d = coastDistance(ctx, g, (mx + 0.5) / g.scale, (my + 0.5) / g.scale) * g.scale; // mask px
        const s = 128 - d * 85; // ~1.5 mask px anti-aliased edge
        v = s <= 0 ? 0 : s >= 255 ? 255 : Math.round(s);
      }
      t[y * ts + x] = v;
      if (v) any = true;
    }
  }
  return any ? t : null;
}

/** Flat-ish elevation at `byte` (the parent's height at the spot), on land only, with a gentle
 * zero-mean undulation. */
export function siteElevationTile(byte: number, land: Uint8Array | null, g: SiteGeometry, key: number): Uint8Array | null {
  if (!land || byte <= 0) return null;
  const ts = g.tileSize;
  const tx = key % 65536;
  const ty = Math.floor(key / 65536);
  const cell = Math.max(16, Math.floor(Math.min(g.width, g.height) * g.scale * 0.1));
  const t = new Uint8Array(ts * ts);
  let any = false;
  for (let i = 0; i < t.length; i++) {
    if (land[i] < 128) continue;
    const x = i % ts;
    const y = (i - x) / ts;
    const v = byte + Math.round(fbm(tx * ts + x + 0.5, ty * ts + y + 0.5, cell, 3, (g.seed ^ ELEV_SALT) | 0) * 3);
    t[i] = v < 1 ? 1 : v > 255 ? 255 : v;
    any = true;
  }
  return any ? t : null;
}

/** Every tile key of a store covering the child. */
export function siteTileKeys(g: Pick<SiteGeometry, 'width' | 'height' | 'scale' | 'tileSize'>): number[] {
  const keys: number[] = [];
  const tx = Math.ceil(Math.ceil(g.width * g.scale) / g.tileSize);
  const ty = Math.ceil(Math.ceil(g.height * g.scale) / g.tileSize);
  for (let y = 0; y < ty; y++) for (let x = 0; x < tx; x++) keys.push(tileKey(x, y));
  return keys;
}

/** The site's river (course + settings) along the parent river's flow, through the middle, or
 * null. The id is the parent river's (null when the parent water was not a recorded river: the
 * caller gives it a fresh one). */
export function siteRiver(ctx: SiteContext, g: SiteGeometry): (Omit<RiverItem, 'id'> & { id: string | null }) | null {
  if (!ctx.river.present) return null;
  const a = (ctx.river.flowDeg ?? ((ctx.coast.facingDeg ?? 90) % 360)) * D2R;
  const fx = Math.sin(a);
  const fy = -Math.cos(a);
  const short = Math.min(g.width, g.height);
  const L = Math.hypot(g.width, g.height) * 0.6;
  const pts: number[] = [];
  const N = 8;
  for (let i = 0; i <= N; i++) {
    const s = -L + (2 * L * i) / N;
    // A hashed sideways nudge per knot (not at the ends' outer points) for a natural line.
    const h = hash3(i, 0, g.seed ^ 0x51ae) / 4294967296 - 0.5;
    const side = i === 0 || i === N ? 0 : h * short * 0.12;
    pts.push(g.width / 2 + fx * s - fy * side, g.height / 2 + fy * s + fx * side);
  }
  const width = Math.max(6, Math.min(160, short * 0.025));
  return { id: ctx.river.id ?? null, points: pts.map((v) => Math.round(v * 100) / 100), width: Math.round(width * 100) / 100, roughness: 0.4, meander: Math.round(width * 200) / 100, fadeIn: false, taper: false, seed: hash3(7, 11, g.seed) % 1_000_000_000 };
}
