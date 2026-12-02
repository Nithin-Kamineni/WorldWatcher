/** Detail a child map adds that its parent is too coarse to hold (Plan 12 S5, background page
 * section 6, modes "resample" and "refine").
 *
 * A child made by resampling is the parent blown up: bilinear upsampling turns the parent's
 * crisp, anti-aliased coast into a soft ramp `zoom` child px wide, and the elevation is just as
 * smooth. This module puts back what a map at the child's scale would show:
 *
 *   - LAND: only pixels strictly inside the ramp (0 < v < 255) change. Each gets a zero-mean value
 *     noise offset (so the 128 contour - the coast - moves to and fro inside the ramp) and is then
 *     re-sharpened around 128, giving a crisp ~1-2 px anti-aliased edge again. Pixels at 0 or 255
 *     never change, so the coast can never leave the parent's transition band: shrunk back down,
 *     the child still is the parent (pinned by `childDetail.test.ts`).
 *   - ELEVATION: fine zero-mean height noise, on land only (the land byte >= 128 at that px), so
 *     the hills the parent smoothed away come back without lifting the sea.
 *
 * "refine" (8x-64x) uses larger-scale, stronger noise than "resample" (<= 8x).
 *
 * Rivers in refine mode (`mapRiverToChild`, `subtractCoverage`) are here too: their maths is
 * pure, the laying is in io/detailMapIo.ts.
 *
 * DETERMINISM (CLAUDE.md procgen rules): integer hashes only (Math.imul), value noise with a
 * polynomial fade, + - * / and floor. Every pixel is a function of its WHOLE-CHILD mask position,
 * so a tile split, a worker and node give the same bytes; one golden hash pins the stage. */
import { tileKey } from '../../../engine/maskTiles';
import type { RiverItem } from '../document/rivers';
import { RIVER_LIMITS, type RiverStroke } from '../procgen/river';
import type { ChildMode } from './scaleLadder';

export interface ChildDetailParams {
  /** uint32. */
  seed: number;
  /** Child mask px per parent mask px (>= 1). */
  zoom: number;
  mode: Extract<ChildMode, 'resample' | 'refine'>;
}

// ------------------------------------------------------------------------------ noise

/** Integer lattice hash (murmur3 finaliser), the same family as landmass.ts / river.ts. */
export function hash3(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

const lattice = (ix: number, iy: number, seed: number) => (hash3(ix, iy, seed) / 4294967296) * 2 - 1;
const fade = (t: number) => t * t * (3 - 2 * t);

/** Value noise in -1..1 at (x, y) with lattice spacing `cell` (integer px). */
export function valueNoise(x: number, y: number, cell: number, seed: number): number {
  const ix = Math.floor(x / cell);
  const iy = Math.floor(y / cell);
  const fx = fade((x - ix * cell) / cell);
  const fy = fade((y - iy * cell) / cell);
  const a = lattice(ix, iy, seed);
  const b = lattice(ix + 1, iy, seed);
  const c = lattice(ix, iy + 1, seed);
  const d = lattice(ix + 1, iy + 1, seed);
  const top = a + (b - a) * fx;
  const bot = c + (d - c) * fx;
  return top + (bot - top) * fy;
}

/** fBm of `octaves` value-noise octaves (cell halves, amplitude halves), normalised to -1..1. */
export function fbm(x: number, y: number, cell: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let c = cell;
  for (let o = 0; o < octaves; o++) {
    sum += valueNoise(x, y, c, (seed + Math.imul(o + 1, 0x632be5ab)) | 0) * amp;
    norm += amp;
    amp *= 0.5;
    c = Math.max(2, Math.floor(c / 2));
  }
  return sum / norm;
}

// ------------------------------------------------------------------------------ the stage

interface Tuning {
  /** Land noise lattice spacing, child mask px. */
  cell: number;
  octaves: number;
  /** Fraction of the ramp the contour may travel (1 = the whole ramp). */
  strength: number;
  /** Re-sharpening gain around 128. */
  sharpen: number;
  /** Elevation noise lattice spacing and amplitude (bytes). */
  elevCell: number;
  elevAmp: number;
}

export function detailTuning(p: ChildDetailParams): Tuning {
  const z = Math.max(1, p.zoom);
  if (p.mode === 'refine')
    return { cell: Math.max(8, Math.floor(z * 3)), octaves: 4, strength: 1, sharpen: Math.max(1, z * 0.75), elevCell: Math.max(8, Math.floor(z * 2)), elevAmp: 8 };
  return { cell: Math.max(4, Math.floor(z * 1.5)), octaves: 3, strength: 0.85, sharpen: Math.max(1, z * 0.75), elevCell: Math.max(4, Math.floor(z)), elevAmp: 3 };
}

const LAND_SALT = 0x1a2b3c4d;
const ELEV_SALT = 0x5e1e7a71;

/** Detail one land tile (R8, `tileSize`²) at tile (tx, ty). Returns a NEW tile, or the same
 * object when nothing in it is in a transition band. */
export function detailLandTile(tile: Uint8Array, tx: number, ty: number, tileSize: number, p: ChildDetailParams): Uint8Array {
  const t = detailTuning(p);
  const seed = (p.seed ^ LAND_SALT) | 0;
  let out: Uint8Array | null = null;
  const ox = tx * tileSize;
  const oy = ty * tileSize;
  for (let y = 0; y < tileSize; y++) {
    const row = y * tileSize;
    for (let x = 0; x < tileSize; x++) {
      const v = tile[row + x];
      if (v === 0 || v === 255) continue;
      const n = fbm(ox + x + 0.5, oy + y + 0.5, t.cell, t.octaves, seed);
      const moved = v + n * 127 * t.strength;
      const s = 128 + (moved - 128) * t.sharpen;
      const b = s <= 0 ? 0 : s >= 255 ? 255 : Math.round(s);
      if (b !== v) {
        out ??= tile.slice();
        out[row + x] = b;
      }
    }
  }
  return out ?? tile;
}

/** Fine zero-mean height noise on land only. `land` is the (detailed) land tile at the same key
 * (elevation shares the land's tile keys); null = no land there, nothing changes. */
export function detailElevationTile(elev: Uint8Array, land: Uint8Array | null, tx: number, ty: number, tileSize: number, p: ChildDetailParams): Uint8Array {
  if (!land) return elev;
  const t = detailTuning(p);
  const seed = (p.seed ^ ELEV_SALT) | 0;
  let out: Uint8Array | null = null;
  const ox = tx * tileSize;
  const oy = ty * tileSize;
  for (let i = 0; i < elev.length; i++) {
    if (land[i] < 128) continue;
    const x = i % tileSize;
    const y = (i - x) / tileSize;
    const d = Math.round(fbm(ox + x + 0.5, oy + y + 0.5, t.elevCell, 2, seed) * t.elevAmp);
    if (!d) continue;
    const v = elev[i] + d;
    const b = v < 0 ? 0 : v > 255 ? 255 : v;
    if (b !== elev[i]) {
      out ??= elev.slice();
      out[i] = b;
    }
  }
  return out ?? elev;
}

/** Detail a whole child's resampled land + elevation tiles (by key). Pure; returns new maps. */
export function detailChildTiles(
  land: ReadonlyMap<number, Uint8Array>,
  elevation: ReadonlyMap<number, Uint8Array> | null,
  tileSize: number,
  p: ChildDetailParams,
): { land: Map<number, Uint8Array>; elevation: Map<number, Uint8Array> | null } {
  const outLand = new Map<number, Uint8Array>();
  for (const [k, t] of land) outLand.set(k, detailLandTile(t, k % 65536, Math.floor(k / 65536), tileSize, p));
  let outElev: Map<number, Uint8Array> | null = null;
  if (elevation) {
    outElev = new Map();
    for (const [k, t] of elevation) outElev.set(k, detailElevationTile(t, outLand.get(k) ?? null, k % 65536, Math.floor(k / 65536), tileSize, p));
  }
  return { land: outLand, elevation: outElev };
}

/** A stable seed for a child (from the parent id and where the child sits). FNV-1a. */
export function childSeed(parts: ReadonlyArray<string | number>): number {
  let h = 0x811c9dc5;
  const s = parts.join('|');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Box-downsample an R8 tile set by an integer factor (tests and the shrink-back check). */
export function boxDownsample(tiles: ReadonlyMap<number, Uint8Array>, tileSize: number, maskW: number, maskH: number, f: number): Uint8Array {
  const w = Math.floor(maskW / f);
  const h = Math.floor(maskH / f);
  const out = new Uint8Array(w * h);
  for (let by = 0; by < h; by++)
    for (let bx = 0; bx < w; bx++) {
      let sum = 0;
      for (let j = 0; j < f; j++)
        for (let i = 0; i < f; i++) {
          const x = bx * f + i;
          const y = by * f + j;
          const t = tiles.get(tileKey(Math.floor(x / tileSize), Math.floor(y / tileSize)));
          if (t) sum += t[(y % tileSize) * tileSize + (x % tileSize)];
        }
      out[by * w + bx] = Math.round(sum / (f * f));
    }
  return out;
}

// ------------------------------------------------------------------------------ refine: rivers

/** Narrowest a re-laid river is, child px. */
export const MIN_CHILD_RIVER_PX = 3;

/** The parent river as a child river with the SAME id (R9: a river keeps its name down the
 * chain). The course is the parent's DRAWN centreline (its meandered stroke, thinned), not the
 * clicked points, so the child's river runs where the parent's water was; it then gets a small
 * child-scale meander of its own for bends. Width scales by `s` (child px per parent px) but is
 * capped at `maxWidth`: rivers on a map are drawn exaggerated, and a parent's 16 px river at 30x
 * would be a lake. Returns null when nothing of it lands on the child. */
export function mapRiverToChild(
  item: RiverItem,
  stroke: Pick<RiverStroke, 'xy'>,
  map: (x: number, y: number) => { x: number; y: number },
  s: number,
  child: { width: number; height: number },
): RiverItem | null {
  const pts: number[] = [];
  const step = Math.max(2, Math.floor(stroke.xy.length / 2 / 400)); // <= ~400 course points
  const n = stroke.xy.length / 2;
  let inside = false;
  const margin = Math.max(child.width, child.height) * 0.05;
  for (let i = 0; i < n; i += step) addPt(i);
  if ((n - 1) % step) addPt(n - 1);
  function addPt(i: number) {
    const p = map(stroke.xy[i * 2], stroke.xy[i * 2 + 1]);
    pts.push(p.x, p.y);
    if (p.x >= -margin && p.y >= -margin && p.x <= child.width + margin && p.y <= child.height + margin) inside = true;
  }
  if (!inside || pts.length < 4) return null;
  const long = Math.max(child.width, child.height);
  const maxWidth = Math.max(8, Math.min(RIVER_LIMITS.width.max, long / 170));
  const width = Math.max(MIN_CHILD_RIVER_PX, Math.min(maxWidth, item.width * s));
  const meander = Math.min(long * 0.02, Math.max(4, width * 1.5));
  return { ...item, points: pts, width: Math.round(width * 100) / 100, meander: Math.round(meander * 100) / 100 };
}

/** Take a river's own coverage out of a mask (saturating), in place. Keys missing in `tiles` are
 * skipped; tiles that end up empty are deleted. */
export function subtractCoverage(tiles: Map<number, Uint8Array>, cov: ReadonlyMap<number, Uint8Array>): void {
  for (const [k, c] of cov) {
    const b = tiles.get(k);
    if (!b) continue;
    let any = false;
    for (let i = 0; i < b.length; i++) {
      const v = b[i] > c[i] ? b[i] - c[i] : 0;
      b[i] = v;
      if (v) any = true;
    }
    if (!any) tiles.delete(k);
  }
}
