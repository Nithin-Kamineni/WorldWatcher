/** Plan 12 S4 "forests": where the world's forests stand, as tree stamps (`PlacedObject`s).
 *
 * Input is the world's compact climate fields (`ClimateFields`: forest density 0..255, biome, land)
 * plus an asset palette per forest kind. The output is a plain list of objects; the editor action
 * (`applyVegetation.ts` `plantForests`) writes it as one undo step.
 *
 * Rules (same determinism rules as procgen / scatter - integer hashes and polynomial trig only, no
 * Math.random / sin / exp / pow):
 *
 *   - A jittered grid over the WHOLE map (`worldCellGrid`): rows `spacing` px tall, and on a globe
 *     map (fields projection 'sphere') each row has as many cells as its true circumference allows,
 *     so cells get wider in canvas px toward the poles and trees are spaced by real distance, not
 *     packed into the stretched polar rows. Every cell's candidate is a hash of (gx, gy, seed), so
 *     nothing depends on how a run is split.
 *   - A candidate is kept with probability = the forest density there (bilinear over the field),
 *     broken up by a coarse value noise and eased with a smoothstep, so a forest's edge thins out
 *     over a patchy belt into grassland instead of stopping on a line. The density multiplier
 *     scales it.
 *   - Never on sea or lakes (field), and never where the EDITOR's own land mask says water
 *     (`isLand`), so hand-edited coasts are respected.
 *   - Tree kind follows the biome: conifers in taiga / tundra / alpine, palms / jungle trees in
 *     rainforest and mangrove, broadleaf elsewhere; an empty kind falls back to the generic list.
 *   - Ids are `wf<seed36>.<gx36>.<gy36>`: planting again with the same settings yields the same ids,
 *     so re-planting replaces rather than duplicates.
 *
 * Pure; `forests.test.ts` pins a golden hash. */
import type { PlacedObject } from '../document/objects';
import { vnoise } from '../paint/materialGen';
import { cosT, hash2 } from '../props/math';
import { BIOME_IDS, type BiomeId } from './biomes';
import { fieldIndex, type ClimateFields } from './climateRecord';

export const FOREST_ID_PREFIX = 'wf';
/** Default cap on planted trees (the editor raises the spacing to fit under it). */
export const FOREST_MAX_OBJECTS = 120_000;

export type ForestKind = 'conifer' | 'broadleaf' | 'jungle';

/** Asset ids per forest kind; `generic` is used for any kind whose list is empty. */
export interface ForestPalette {
  conifer: readonly string[];
  broadleaf: readonly string[];
  jungle: readonly string[];
  generic: readonly string[];
}

export const FOREST_KIND_OF_BIOME: Record<BiomeId, ForestKind> = {
  ice: 'conifer',
  tundra: 'conifer',
  alpine: 'conifer',
  taiga: 'conifer',
  'temperate-forest': 'broadleaf',
  grassland: 'broadleaf',
  shrubland: 'broadleaf',
  desert: 'broadleaf',
  savanna: 'broadleaf',
  rainforest: 'jungle',
  swamp: 'broadleaf',
  mangrove: 'jungle',
};

// Salts: one independent hash stream per decision.
const SALT_X = 0x0f0e5701;
const SALT_Y = 0x0f0e5702;
const SALT_KEEP = 0x0f0e5703;
const SALT_ASSET = 0x0f0e5704;
const SALT_SCALE = 0x0f0e5705;
const SALT_FLIP = 0x0f0e5706;
const SALT_NOISE = 0x0f0e5707;

const INV32 = 1 / 4294967296;

// ------------------------------------------------------------------------------ the shared grid

/** A whole-map cell grid with true-distance spacing on globes. Row `gy` covers y in
 * [gy * pitch, (gy + 1) * pitch); it has `cols(gy)` cells of width `width / cols(gy)`. */
export interface WorldCellGrid {
  pitch: number;
  rows: number;
  sphere: boolean;
  width: number;
  height: number;
  cols(gy: number): number;
  /** cos(latitude) of the row's centre (1 on flat maps). */
  rowCos(gy: number): number;
}

/** cos of the latitude at canvas y on an equirect canvas of height `h` (lat 90 at the top). */
export function latCos(y: number, h: number): number {
  const latDeg = 90 - (180 * y) / h;
  const c = cosT(latDeg / 360);
  return c < 0 ? 0 : c;
}

export function worldCellGrid(width: number, height: number, pitch: number, sphere: boolean): WorldCellGrid {
  const p = Math.max(1, pitch);
  const rows = Math.max(1, Math.ceil(height / p));
  const flatCols = Math.max(1, Math.ceil(width / p));
  const cosCache = new Float64Array(rows);
  const colCache = new Int32Array(rows);
  for (let gy = 0; gy < rows; gy++) {
    const yc = Math.min(height, (gy + 0.5) * p);
    const c = sphere ? latCos(yc, height) : 1;
    cosCache[gy] = c;
    colCache[gy] = sphere ? Math.max(1, Math.round((width * c) / p)) : flatCols;
  }
  return { pitch: p, rows, sphere, width, height, cols: (gy) => colCache[gy], rowCos: (gy) => cosCache[gy] };
}

/** Jittered candidate point of cell (gx, gy): inside the middle 70% of the cell, so neighbours
 * never land on top of each other. */
export function cellPoint(g: WorldCellGrid, gx: number, gy: number, seed: number): { x: number; y: number } {
  const cw = g.width / g.cols(gy);
  const u = 0.15 + 0.7 * hash2(gx, gy, seed ^ SALT_X) * INV32;
  const v = 0.15 + 0.7 * hash2(gx, gy, seed ^ SALT_Y) * INV32;
  return { x: (gx + u) * cw, y: (gy + v) * g.pitch };
}

// ------------------------------------------------------------------------------ field sampling

/** Bilinear forest density 0..1 at a canvas point (x wraps on globes). */
export function forestAt(f: ClimateFields, x: number, y: number): number {
  const fx = (x / f.canvas.width) * f.w - 0.5;
  const fy = (y / f.canvas.height) * f.h - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const sphere = f.projection === 'sphere';
  const col = (c: number) => (sphere ? ((c % f.w) + f.w) % f.w : c < 0 ? 0 : c >= f.w ? f.w - 1 : c);
  const row = (r: number) => (r < 0 ? 0 : r >= f.h ? f.h - 1 : r);
  const a = col(x0);
  const b = col(x0 + 1);
  const r0 = row(y0) * f.w;
  const r1 = row(y0 + 1) * f.w;
  const top = f.forest[r0 + a] + (f.forest[r0 + b] - f.forest[r0 + a]) * tx;
  const bot = f.forest[r1 + a] + (f.forest[r1 + b] - f.forest[r1 + a]) * tx;
  return (top + (bot - top) * ty) / 255;
}

const smooth = (a: number, b: number, x: number): number => {
  const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a);
  return t * t * (3 - 2 * t);
};

// ------------------------------------------------------------------------------ planting

export interface ForestPlanInput {
  fields: ClimateFields;
  /** u32 */
  seed: number;
  /** Grid pitch, canvas px (at the equator on a globe). */
  spacing: number;
  /** Multiplies the density (1 = as the climate has it). 0..3. */
  density: number;
  palette: ForestPalette;
  /** The editor's land mask (false = water): hand-edited coasts win over the world's. */
  isLand?: (x: number, y: number) => boolean;
  /** Per-asset placement factor (battlemap footprint); omitted = 1. */
  assetScales?: Readonly<Record<string, number>>;
  /** Stop adding objects past this many (`capped` is set; `count` keeps counting). */
  maxObjects?: number;
}

export interface ForestPlan {
  objects: PlacedObject[];
  /** Trees the settings call for (may exceed `objects.length` when capped). */
  count: number;
  capped: boolean;
  /** Cells looked at. */
  candidates: number;
  /** Per kind, of the placed ones. */
  byKind: Record<ForestKind, number>;
}

/** The trees for a world: see the header for the rules. */
export function planForests(input: ForestPlanInput): ForestPlan {
  const f = input.fields;
  const seed = input.seed >>> 0;
  const W = f.canvas.width;
  const H = f.canvas.height;
  const sphere = f.projection === 'sphere';
  const g = worldCellGrid(W, H, input.spacing, sphere);
  const max = input.maxObjects ?? FOREST_MAX_OBJECTS;
  const density = Math.min(3, Math.max(0, input.density));
  const lists: Record<ForestKind, readonly string[]> = {
    conifer: input.palette.conifer.length ? input.palette.conifer : input.palette.generic,
    broadleaf: input.palette.broadleaf.length ? input.palette.broadleaf : input.palette.generic,
    jungle: input.palette.jungle.length ? input.palette.jungle : input.palette.generic,
  };
  // Edge noise: ~12 lattice cells per 1000 px of the long side, periodic across a globe's seam.
  const long = Math.max(W, H);
  const period = Math.max(2, Math.round(long / 90));
  const kScale = period / long;
  const seed36 = seed.toString(36);
  const out: PlacedObject[] = [];
  const byKind: Record<ForestKind, number> = { conifer: 0, broadleaf: 0, jungle: 0 };
  let count = 0;
  let candidates = 0;
  if (!(density > 0)) return { objects: out, count, capped: false, candidates, byKind };
  for (let gy = 0; gy < g.rows; gy++) {
    const cols = g.cols(gy);
    for (let gx = 0; gx < cols; gx++) {
      const p = cellPoint(g, gx, gy, seed);
      if (p.x >= W || p.y >= H) continue;
      candidates++;
      const fi = fieldIndex(f, p.x, p.y);
      if (f.land[fi] !== 1) continue;
      const fd = forestAt(f, p.x, p.y);
      if (fd <= 0) continue;
      const n = vnoise(p.x * kScale, p.y * kScale, period, seed ^ SALT_NOISE);
      const ragged = fd * (0.6 + 0.8 * n);
      const keep = smooth(0.1, 0.8, ragged) * density;
      if (keep <= 0) continue;
      if (keep < 1 && (hash2(gx, gy, seed ^ SALT_KEEP) >>> 8) >= Math.floor(keep * 16777216)) continue;
      if (input.isLand && !input.isLand(p.x, p.y)) continue;
      const b = f.biome[fi];
      const kind = b < BIOME_IDS.length ? FOREST_KIND_OF_BIOME[BIOME_IDS[b]] : 'broadleaf';
      const list = lists[kind];
      if (!list.length) continue;
      count++;
      if (out.length >= max) continue;
      const asset = list[hash2(gx, gy, seed ^ SALT_ASSET) % list.length];
      // Taller crowns where the forest is thick, +-12% jitter.
      const jitter = (hash2(gx, gy, seed ^ SALT_SCALE) * INV32 - 0.5) * 0.24;
      const s = Math.round((0.85 + 0.25 * fd + jitter) * (input.assetScales?.[asset] ?? 1) * 1000) / 1000;
      const o: PlacedObject = { id: `${FOREST_ID_PREFIX}${seed36}.${gx.toString(36)}.${gy.toString(36)}`, asset, x: Math.round(p.x * 16) / 16, y: Math.round(p.y * 16) / 16 };
      if (s !== 1) o.scale = s;
      if (hash2(gx, gy, seed ^ SALT_FLIP) & 1) o.flipX = true;
      out.push(o);
      byKind[kind]++;
    }
  }
  return { objects: out, count, capped: count > out.length, candidates, byKind };
}

/** Sort asset rows into the forest kinds by their name, set and tags. Dead trees, stumps, logs
 * and colour masks are left out. Order is kept (the catalogue's ranking). */
export function classifyTreeAssets(rows: ReadonlyArray<{ id: string; name: string; set?: string | null; tags?: readonly string[] }>, perKind = 8): ForestPalette {
  const conifer: string[] = [];
  const broadleaf: string[] = [];
  const jungle: string[] = [];
  const generic: string[] = [];
  for (const r of rows) {
    const text = `${r.name} ${r.set ?? ''} ${(r.tags ?? []).join(' ')}`.toLowerCase();
    if (/dead|stump|\blogs?\b|burnt|burned|bare|fallen|\bmask\b|sapling|bush|shrub/.test(text)) continue;
    const kind: ForestKind = /pine|conifer|spruce|\bfirs?\b|evergreen|taiga|cedar|larch|boreal/.test(text) ? 'conifer' : /palm|jungle|tropic|banana|rainforest|mangrove/.test(text) ? 'jungle' : 'broadleaf';
    const list = kind === 'conifer' ? conifer : kind === 'jungle' ? jungle : broadleaf;
    if (list.length < perKind) list.push(r.id);
    if (generic.length < perKind && kind !== 'jungle') generic.push(r.id);
  }
  if (!generic.length) generic.push(...jungle);
  return { conifer, broadleaf, jungle, generic };
}
