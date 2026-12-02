/** Plan 12 S13: hex-crawl "one terrain per hex". Classifies every hex of the map's hex grid from the
 * coarse land / elevation / freshwater grid (and the world's biomes when the map has a generated
 * world; else a seeded moisture noise), and picks a hashed share of land hexes to hold a site
 * (lair / ruin / village / shrine / camp).
 *
 * The hex geometry is the map grid's (core/overlay/grid.ts: `pxPerSquare` = flat-to-flat width,
 * odd-q / odd-r offset coordinates), so each hex lines up with the drawn grid. Corners are computed
 * here from exact constants (no trig). Pure, seeded, integer hashes; golden in `hexcrawl.test.ts`. */
import { cellCentre, type GridGeom } from '../../overlay/grid';
import { BIOME_IDS } from '../biomes';
import { cellIndexAt, fnv, maxElev, noise01, rnd, round1, type CrawlGrid } from './crawlCommon';

export const HEX_TERRAINS = ['water', 'lake', 'plains', 'forest', 'hills', 'mountains', 'swamp', 'desert'] as const;
export type HexTerrain = (typeof HEX_TERRAINS)[number];

export const HEX_TERRAIN_INFO: Record<HexTerrain, { label: string; colour: string }> = {
  water: { label: 'Water', colour: '#4f7fa6' },
  lake: { label: 'Lake', colour: '#6aa4c4' },
  plains: { label: 'Plains', colour: '#c9c26a' },
  forest: { label: 'Forest', colour: '#3f7a3a' },
  hills: { label: 'Hills', colour: '#a98b52' },
  mountains: { label: 'Mountains', colour: '#7d6e62' },
  swamp: { label: 'Swamp', colour: '#5e7650' },
  desert: { label: 'Desert', colour: '#e0c27e' },
};

export const HEX_SITE_KINDS = ['lair', 'ruin', 'village', 'shrine', 'camp'] as const;
export type HexSiteKind = (typeof HEX_SITE_KINDS)[number];
export const HEX_SITE_LABELS: Record<HexSiteKind, string> = { lair: 'Lair', ruin: 'Ruin', village: 'Village', shrine: 'Shrine', camp: 'Camp' };

export interface HexcrawlSettings {
  seed: number;
  /** 0..1: share of land hexes holding a site (0 = no sites layer content). */
  sites: number;
  /** 0..1 fill opacity of the terrain hexes. */
  opacity: number;
  /** Hex flat-to-flat width in image px; 0 = the map's hex grid, else a default (long edge / 40). */
  hexPx: number;
}

export const HEXCRAWL_DEFAULTS: HexcrawlSettings = { seed: 1, sites: 0.12, opacity: 0.45, hexPx: 0 };

const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

export function normalizeHexcrawl(raw: unknown): HexcrawlSettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = HEXCRAWL_DEFAULTS;
  return {
    seed: Math.round(num(o.seed, d.seed, 0, 2147483647)),
    sites: num(o.sites, d.sites, 0, 1),
    opacity: num(o.opacity, d.opacity, 0.05, 1),
    hexPx: Math.round(num(o.hexPx, d.hexPx, 0, 4096)),
  };
}

export function hexcrawlSummary(s: HexcrawlSettings): string {
  const size = s.hexPx > 0 ? `${s.hexPx} px hexes` : "the map's hexes";
  const sites = s.sites > 0 ? `about ${Math.round(s.sites * 100)}% of land hexes with a site` : 'no sites';
  return `One terrain per hex on ${size}, ${sites}, fill ${Math.round(s.opacity * 100)}% (seed ${s.seed})`;
}

export interface HexCell {
  col: number;
  row: number;
  cx: number;
  cy: number;
  /** Six corners, flat image px, in grid.ts's order. */
  corners: number[];
  terrain: HexTerrain;
}

export interface HexSite {
  col: number;
  row: number;
  x: number;
  y: number;
  kind: HexSiteKind;
}

export interface HexcrawlResult {
  hexes: HexCell[];
  sites: HexSite[];
  counts: Record<HexTerrain, number>;
}

const SQRT3 = Math.sqrt(3);

/** The cells of a hex grid that overlap the canvas (by bounding box). */
export function hexCells(geom: GridGeom, width: number, height: number): Array<{ col: number; row: number; cx: number; cy: number }> {
  const w = geom.pxPerSquare;
  const R = w / SQRT3;
  const out: Array<{ col: number; row: number; cx: number; cy: number }> = [];
  const flat = geom.hexOrientation !== 'pointed';
  const stepX = flat ? 1.5 * R : w;
  const stepY = flat ? w : 1.5 * R;
  const c0 = Math.floor(-geom.offsetX / stepX) - 1;
  const r0 = Math.floor(-geom.offsetY / stepY) - 1;
  const c1 = Math.ceil((width - geom.offsetX) / stepX) + 1;
  const r1 = Math.ceil((height - geom.offsetY) / stepY) + 1;
  const half = flat ? R : w / 2;
  const halfY = flat ? w / 2 : R;
  for (let row = r0; row <= r1; row++)
    for (let col = c0; col <= c1; col++) {
      const c = cellCentre(geom, { col, row });
      // keep a hex when its bounding box overlaps the canvas
      if (c.x <= -half || c.y <= -halfY || c.x >= width + half || c.y >= height + halfY) continue;
      out.push({ col, row, cx: c.x, cy: c.y });
    }
  return out;
}

/** A hex's corners from exact constants (flat: left corner first; pointed: top corner first). */
export function hexCorners(geom: GridGeom, cx: number, cy: number): number[] {
  const w = geom.pxPerSquare;
  const R = w / SQRT3;
  const off =
    geom.hexOrientation === 'pointed'
      ? [0, -R, w / 2, -R / 2, w / 2, R / 2, 0, R, -w / 2, R / 2, -w / 2, -R / 2]
      : [-R, 0, -R / 2, -w / 2, R / 2, -w / 2, R, 0, R / 2, w / 2, -R / 2, w / 2];
  const out: number[] = [];
  for (let i = 0; i < 12; i += 2) out.push(round1(cx + off[i]), round1(cy + off[i + 1]));
  return out;
}

const B = (id: (typeof BIOME_IDS)[number]) => BIOME_IDS.indexOf(id);

/** Classify one hex from its samples. Exported for the tests. */
export function classifyHex(
  s: { water: number; lake: number; elevRel: number; relief: number; river: number; moisture: number; biome: number | null; rugged: number },
): HexTerrain {
  if (s.water >= 0.5) return 'water';
  if (s.lake >= 0.5) return 'lake';
  if (s.elevRel >= 0.6 || s.rugged >= 0.86) return 'mountains';
  if (s.elevRel >= 0.33 || s.relief >= 0.3 || s.rugged >= 0.72) return 'hills';
  if (s.biome !== null) {
    if (s.biome === B('swamp') || s.biome === B('mangrove')) return 'swamp';
    if (s.biome === B('desert') || s.biome === B('shrubland')) return s.biome === B('desert') ? 'desert' : 'plains';
    if (s.biome === B('taiga') || s.biome === B('temperate-forest') || s.biome === B('rainforest')) return 'forest';
    if (s.biome === B('alpine')) return 'hills';
    return 'plains';
  }
  const wet = s.moisture + (s.river > 0 ? 0.12 : 0);
  if (wet >= 0.74 && s.elevRel < 0.15) return 'swamp';
  if (wet >= 0.54) return 'forest';
  if (wet < 0.2) return 'desert';
  return 'plains';
}

/** Sample offsets inside a hex, in units of R (centre + six at 0.55 R). */
const SAMPLES: ReadonlyArray<[number, number]> = [
  [0, 0],
  [-0.55, 0],
  [-0.275, -0.476],
  [0.275, -0.476],
  [0.55, 0],
  [0.275, 0.476],
  [-0.275, 0.476],
];

const SITE_WEIGHTS: Record<HexTerrain, Partial<Record<HexSiteKind, number>>> = {
  water: {},
  lake: {},
  plains: { village: 4, ruin: 2, shrine: 1.5, camp: 2, lair: 1 },
  forest: { lair: 3, ruin: 2, camp: 2, shrine: 1.5, village: 1 },
  hills: { ruin: 3, lair: 2, camp: 2, village: 1.5, shrine: 1 },
  mountains: { lair: 4, ruin: 2, shrine: 1.5, camp: 1 },
  swamp: { lair: 3, ruin: 2, shrine: 1, camp: 1 },
  desert: { ruin: 3, camp: 3, lair: 2, shrine: 1.5 },
};

function pickSite(t: HexTerrain, r: number): HexSiteKind | null {
  const w = SITE_WEIGHTS[t];
  let total = 0;
  for (const k of HEX_SITE_KINDS) total += w[k] ?? 0;
  if (!total) return null;
  let acc = 0;
  for (const k of HEX_SITE_KINDS) {
    acc += (w[k] ?? 0) / total;
    if (r < acc) return k;
  }
  return HEX_SITE_KINDS[HEX_SITE_KINDS.length - 1];
}

/** The whole hex-crawl. `geom` must be a hex grid. */
export function buildHexcrawl(grid: CrawlGrid, geom: GridGeom, settings: HexcrawlSettings): HexcrawlResult {
  const s = normalizeHexcrawl(settings);
  const { width, height } = grid.canvas;
  const R = geom.pxPerSquare / SQRT3;
  const peak = maxElev(grid);
  const useBiome = !!grid.fromWorld && !!grid.biome;
  const moistCell = Math.max(8, Math.round(geom.pxPerSquare * 5));
  const ruggedCell = Math.max(8, Math.round(geom.pxPerSquare * 3));
  const counts = Object.fromEntries(HEX_TERRAINS.map((t) => [t, 0])) as Record<HexTerrain, number>;
  const hexes: HexCell[] = [];
  const sites: HexSite[] = [];
  for (const c of hexCells(geom, width, height)) {
    let water = 0;
    let lake = 0;
    let n = 0;
    let eSum = 0;
    let eMin = Infinity;
    let eMax = -Infinity;
    let landN = 0;
    let river = 0;
    const votes = new Map<number, number>();
    for (const [ox, oy] of SAMPLES) {
      const x = Math.min(width - 0.5, Math.max(0.5, c.cx + ox * R));
      const y = Math.min(height - 0.5, Math.max(0.5, c.cy + oy * R));
      const i = cellIndexAt(grid, x, y);
      n++;
      const l = grid.land[i];
      if (l === 0) water++;
      else if (l === 2) lake++;
      else {
        landN++;
        const e = grid.elevM[i];
        eSum += e;
        if (e < eMin) eMin = e;
        if (e > eMax) eMax = e;
        if (grid.river && grid.river[i] > 0) river++;
        if (useBiome && grid.biome![i] !== 255) votes.set(grid.biome![i], (votes.get(grid.biome![i]) ?? 0) + 1);
      }
    }
    let biome: number | null = null;
    if (useBiome) {
      let best = 0;
      for (const [b, v] of [...votes].sort((a, b) => a[0] - b[0]))
        if (v > best) {
          best = v;
          biome = b;
        }
    }
    const elevRel = peak > 0 && landN ? eSum / landN / peak : 0;
    const relief = peak > 0 && landN ? (eMax - eMin) / peak : 0;
    // No height data at all: a seeded "rugged" noise stands in for relief (few hills, fewer peaks).
    const rugged = peak > 0 ? 0 : noise01(c.cx, c.cy, ruggedCell, s.seed ^ 0x51ed27);
    const moisture = noise01(c.cx, c.cy, moistCell, s.seed ^ 0x2b7e1516) * 0.75 + noise01(c.cx, c.cy, moistCell / 3, s.seed ^ 0x6a09e667) * 0.25;
    const terrain = classifyHex({ water: water / n, lake: lake / n, elevRel, relief, river, moisture, biome, rugged });
    counts[terrain]++;
    hexes.push({ col: c.col, row: c.row, cx: round1(c.cx), cy: round1(c.cy), corners: hexCorners(geom, c.cx, c.cy), terrain });
    if (s.sites > 0 && terrain !== 'water' && terrain !== 'lake' && c.cx > 0 && c.cy > 0 && c.cx < width && c.cy < height && rnd(s.seed, 11, c.col, c.row) < s.sites) {
      const kind = pickSite(terrain, rnd(s.seed, 12, c.col, c.row));
      if (kind) sites.push({ col: c.col, row: c.row, x: round1(c.cx), y: round1(c.cy), kind });
    }
  }
  return { hexes, sites, counts };
}

/** A short fingerprint of a result (goldens). */
export function hexcrawlFingerprint(r: HexcrawlResult): string {
  return fnv(r.hexes.map((h) => `${h.col},${h.row}:${h.terrain[0]}${h.terrain[1]}`).join(';') + '|' + r.sites.map((s) => `${s.col},${s.row}:${s.kind}`).join(';'));
}
