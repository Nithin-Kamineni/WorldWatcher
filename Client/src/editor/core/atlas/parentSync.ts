/** "Part of my world" sync (Plan 12 S5): parent edits flow DOWN into a child map, child edits go UP
 * the whole chain (city -> province -> kingdom -> world). This is the pure half - tile diffs, the
 * inverse box-downsample of a child tile into the parent's mask, merges, vector item hashes and the
 * 3-way rule, footprint sizes and the push plan's rows. The browser half (fetch, writes, the
 * editor's undo steps) is editor/io/parentSyncIo.ts.
 *
 * The 3-way rule, per child raster tile (stores of RESAMPLED_KINDS layers) and per copied vector
 * item, against the base in `doc.parent.sync` (document/parentLink.ts):
 *
 *   childChanged  = live child tile hash      != sync.tiles[rid][key]
 *   parentChanged = hash of a FRESH resample  != sync.parentTiles[rid][key]
 *                   of the parent's saved tiles
 *
 *   flow down: parent only -> replace the child tile; both -> the child wins (base untouched, so
 *              the next push-up asks); child only -> nothing (it is waiting to go up).
 *   push up:   child changed -> written into the parent (only the parent px whose footprint holds
 *              an EDITED child px - child != the fresh resample - so the rest of the parent is not
 *              nudged by a down-and-up round trip); parent changed too -> a CLASH the DM decides
 *              (Keep parent / Use child / Merge).
 *
 * No base pixels are stored, only hashes: Merge is therefore per-pixel max (land, freshwater,
 * Unexplored - "either map has it") or the average (elevation, paint).
 *
 * A child without a sync base (made before S5) can't tell who changed what, so its first contact
 * only RECORDS the base (`establishBase`) and changes nothing.
 *
 * Pure: no DOM, no fetch. `parentSync.test.ts`. */
import { tileCoords, tileKey } from '../../../engine/maskTiles';
import type { Layer } from '../document/types';
import type { ParentLink, ParentSyncBase } from '../document/parentLink';
import type { PathItem, RegionItem, VectorDelta } from '../document/vector';
import { hashBytes } from './detailResample';
import { childMapper } from './detailMap';
import { childScale, childToParent, parentToChild, pointsTouchRect, type Rect } from './detailRect';
import { frameBounds, frameChildToParent, frameParentToChild, type GlobeFrame, type Pt } from './geoFrame';

// ---------------------------------------------------------------------------- geometry

/** How one child sits in its parent: the link plus both canvases. */
export interface LinkGeom {
  rect: Rect;
  frame?: GlobeFrame;
  child: { width: number; height: number };
  parent: { width: number; height: number };
}

export function linkGeom(link: Pick<ParentLink, 'rect' | 'frame'>, child: { width: number; height: number }, parent: { width: number; height: number }): LinkGeom {
  return { rect: { ...link.rect }, ...(link.frame ? { frame: link.frame } : {}), child: { width: child.width, height: child.height }, parent: { width: parent.width, height: parent.height } };
}

/** Child image px -> parent image px (a framed child's x is unwrapped around its centre). */
export function toParent(g: LinkGeom, x: number, y: number): Pt {
  return g.frame ? frameChildToParent(g.frame, x, y) : childToParent({ x, y }, g.rect, g.child);
}

/** Parent image px -> child image px. */
export function toChild(g: LinkGeom, x: number, y: number): Pt {
  return g.frame ? frameParentToChild(g.frame, x, y) : parentToChild({ x, y }, g.rect, g.child);
}

/** Child px per parent px - what widths scale by. A framed child is isotropic; its vertical
 * scale is the same everywhere (sinusoidal is true along the meridian). */
export function linkScale(g: LinkGeom): number {
  // The very scale detail-map creation copied widths with (detailMap.childMapper), so a copied
  // item's hash matches what came down.
  return childMapper(g.rect, g.child, g.frame).s;
}

/** The bounds, in parent px, of a child-px box (its corners and edge midpoints mapped). */
export function childBoxInParent(g: LinkGeom, box: Rect): Rect {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const fx of [0, 0.5, 1])
    for (const fy of [0, 0.5, 1]) {
      const p = toParent(g, box.x + box.width * fx, box.y + box.height * fy);
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

// ---------------------------------------------------------------------------- tiles

/** A raster store's geometry (SparseMaskTiles' tileSize / channels / scale / mask size). */
export interface StoreGeom {
  tileSize: number;
  channels: 1 | 4;
  /** Mask px per image px. */
  scale: number;
  maskWidth: number;
  maskHeight: number;
}

export type Tiles = Map<number, Uint8Array>;

function isZero(t: Uint8Array): boolean {
  for (let i = 0; i < t.length; i++) if (t[i]) return false;
  return true;
}

/** Tile key (as a string) -> hash, per store. EVERY comparison below takes these maps, never
 * tiles: the hash function is the caller's. The editor uses the tile refs' own hash (sha256 of
 * the deflated tile, `encodeTile`), which is what detail-map creation writes into the base and
 * what a saved tile already carries; `tileHash` (FNV) is a quick stand-in for tests. */
export type HashMap = Record<string, string>;

/** Stable hash of a tile's bytes; null for no tile or an all-zero one (an empty tile is not
 * stored). Two FNV-1a passes with different bases = 64 bits. */
export function tileHash(t: Uint8Array | null | undefined): string | null {
  if (!t || isZero(t)) return null;
  return hashBytes(t).toString(16).padStart(8, '0') + hashBytes(t, 0x2545f491).toString(16).padStart(8, '0');
}

export function hashTiles(tiles: Tiles): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, t] of tiles) {
    const h = tileHash(t);
    if (h) out[String(k)] = h;
  }
  return out;
}

export interface TileState {
  key: number;
  childChanged: boolean;
  parentChanged: boolean;
  /** Hash of the live child tile / of the fresh resample (null = empty). */
  live: string | null;
  fresh: string | null;
}

/** Classify every tile key either side knows about. `live` = the child's tile hashes now; `plain`
 * = the hashes of the PLAIN resample of the parent's current tiles (what `parentTiles` holds). */
export function classifyTiles(live: HashMap, plain: HashMap, base: { tiles?: HashMap; parentTiles?: HashMap }, onlyKeys?: ReadonlySet<number>): TileState[] {
  const keys = new Set<number>();
  for (const m of [live, plain, base.tiles ?? {}, base.parentTiles ?? {}]) for (const k of Object.keys(m)) keys.add(Number(k));
  const out: TileState[] = [];
  for (const key of [...keys].sort((a, b) => a - b)) {
    if (onlyKeys && !onlyKeys.has(key)) continue;
    const l = live[String(key)] ?? null;
    const f = plain[String(key)] ?? null;
    const bt = base.tiles?.[String(key)] ?? null;
    const bp = base.parentTiles?.[String(key)] ?? null;
    out.push({ key, childChanged: l !== bt, parentChanged: f !== bp, live: l, fresh: f });
  }
  return out;
}

function setHash(m: Record<string, string>, key: number, h: string | null): void {
  if (h) m[String(key)] = h;
  else delete m[String(key)];
}

export interface FlowDownTiles {
  /** Child tiles to replace (null = clear): the parent changed there, the child did not. */
  replace: Array<[number, Uint8Array | null]>;
  /** Changed on both maps: the child keeps its own (push-up will ask). */
  kept: number[];
  /** The store's new base. */
  tiles: Record<string, string>;
  parentTiles: Record<string, string>;
}

/** What the parent gives one child store now: the plain resample's hashes (compared with
 * `parentTiles`) and the FINAL tiles the child would hold - the plain resample plus the child's
 * own detail (coast noise, height noise, re-laid refine rivers) - with their hashes. Without
 * detail, final = plain. */
export interface ParentOffer {
  plain: HashMap;
  final: Tiles;
  finalHashes: HashMap;
}

/** Flow down, one store: where only the parent changed, the child takes the FINAL tile. */
export function flowDownTiles(live: HashMap, offer: ParentOffer, base: { tiles?: HashMap; parentTiles?: HashMap }): FlowDownTiles {
  const tiles = { ...(base.tiles ?? {}) };
  const parentTiles = { ...(base.parentTiles ?? {}) };
  const replace: Array<[number, Uint8Array | null]> = [];
  const kept: number[] = [];
  for (const s of classifyTiles(live, offer.plain, base)) {
    if (!s.parentChanged) continue;
    if (s.childChanged) {
      kept.push(s.key);
      continue;
    }
    const fh = offer.finalHashes[String(s.key)] ?? null;
    const f = offer.final.get(s.key);
    replace.push([s.key, f && fh ? f : null]);
    setHash(tiles, s.key, fh);
    setHash(parentTiles, s.key, s.fresh);
  }
  return { replace, kept, tiles, parentTiles };
}

/** A first base for a child that has none: the child as it is, the parent as it is - nothing
 * counts as changed until one of them is edited. */
export function establishBase(live: HashMap, plain: HashMap): { tiles: HashMap; parentTiles: HashMap } {
  return { tiles: { ...live }, parentTiles: { ...plain } };
}

/** A whole sync base from per-store hashes (the child's tiles, the plain resample). */
export function buildSyncBase(parentRevision: number, stores: Iterable<{ rasterId: string; live: HashMap; plain: HashMap }>, items: Record<string, string> = {}, at = new Date().toISOString()): ParentSyncBase {
  const base: ParentSyncBase = { revision: parentRevision, tiles: {}, parentTiles: {}, items: { ...items }, at };
  for (const s of stores) {
    const b = establishBase(s.live, s.plain);
    base.tiles[s.rasterId] = b.tiles;
    base.parentTiles[s.rasterId] = b.parentTiles;
  }
  return base;
}

// ---------------------------------------------------------------------------- push one tile up

export type MergeOp = 'replace' | 'max' | 'avg';

/** How a clash merges, by layer kind: coverage masks take the max (either map has it), heights
 * and paint the average. */
export function mergeOpFor(kind: Layer['kind']): Exclude<MergeOp, 'replace'> {
  return kind === 'land' || kind === 'freshwater' || kind === 'unexplored' ? 'max' : 'avg';
}

function readPx(tiles: Tiles, g: StoreGeom, x: number, y: number, c: number): number {
  if (x < 0 || y < 0 || x >= g.maskWidth || y >= g.maskHeight) return 0;
  const ts = g.tileSize;
  const tx = Math.floor(x / ts);
  const ty = Math.floor(y / ts);
  const t = tiles.get(tileKey(tx, ty));
  return t ? t[((y - ty * ts) * ts + (x - tx * ts)) * g.channels + c] : 0;
}

export interface PushTileInput {
  g: LinkGeom;
  childGeom: StoreGeom;
  /** The child store (live). */
  child: Tiles;
  /** What the parent gives the child now (the FINAL tiles, detail included), in the child's
   * geometry - what "edited" is measured against, so the child's own detail is never pushed. */
  fresh: Tiles;
  parentGeom: StoreGeom;
  /** The parent store: written in place (each touched tile is cloned once, see `owned`). */
  parent: Tiles;
  /** Parent keys already cloned by this push (shared across calls of one store). */
  owned?: Set<number>;
  /** The child tile to push. */
  key: number;
  op: MergeOp;
  /** Refuse (write nothing, `tooSmall`) when the edit spans less than this in the parent, px. */
  minParentExtent?: number;
}

export interface PushTileResult {
  /** Parent tile keys written. */
  touched: number[];
  /** Parent mask px written. */
  written: number;
  /** Edited child px, CHILD image px (null = the tile matches the parent's resample). */
  edited: Rect | null;
  /** The written parent px, PARENT image px (x unwrapped for a framed child). */
  bbox: Rect | null;
  /** The edit is under `minParentExtent` in the parent: nothing was written. */
  tooSmall?: boolean;
}

/** Push one child tile into the parent's mask: every parent mask px whose CENTRE maps into this
 * child tile and whose footprint holds an edited child px becomes the box average of the child px
 * under its footprint (merged with what it held by `op`). Inverse mapping through the frame or the
 * rect, so it works for globe children (the parent wraps in x) and flat ones alike. */
export function pushTile(inp: PushTileInput): PushTileResult {
  const { g, childGeom: cg, parentGeom: pg, child, fresh, parent } = inp;
  const owned = inp.owned ?? new Set<number>();
  const ts = cg.tileSize;
  const ch = cg.channels;
  const [tx, ty] = tileCoords(inp.key);
  const x0 = tx * ts;
  const y0 = ty * ts;
  const x1 = Math.min(cg.maskWidth, x0 + ts);
  const y1 = Math.min(cg.maskHeight, y0 + ts);
  const ct = child.get(inp.key);
  const ft = fresh.get(inp.key);
  // 1. Edited px of this tile (child != fresh resample).
  let ex0 = Infinity;
  let ey0 = Infinity;
  let ex1 = -Infinity;
  let ey1 = -Infinity;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const o = ((y - y0) * ts + (x - x0)) * ch;
      for (let c = 0; c < ch; c++) {
        if ((ct ? ct[o + c] : 0) !== (ft ? ft[o + c] : 0)) {
          if (x < ex0) ex0 = x;
          if (x > ex1) ex1 = x;
          if (y < ey0) ey0 = y;
          if (y > ey1) ey1 = y;
          break;
        }
      }
    }
  }
  if (ex1 < ex0) return { touched: [], written: 0, edited: null, bbox: null };
  const edited: Rect = { x: ex0 / cg.scale, y: ey0 / cg.scale, width: (ex1 + 1 - ex0) / cg.scale, height: (ey1 + 1 - ey0) / cg.scale };
  if (inp.minParentExtent && extentInParent(g, edited) < inp.minParentExtent) return { touched: [], written: 0, edited, bbox: null, tooSmall: true };
  const isEdited = (x: number, y: number): boolean => {
    for (let c = 0; c < ch; c++) if (readPx(child, cg, x, y, c) !== readPx(fresh, cg, x, y, c)) return true;
    return false;
  };

  // 2. Parent mask px to visit: the edited box mapped into the parent, plus a px margin.
  const pb = childBoxInParent(g, edited);
  const px0 = Math.floor(pb.x * pg.scale) - 1;
  const py0 = Math.max(0, Math.floor(pb.y * pg.scale) - 1);
  const px1 = Math.ceil((pb.x + pb.width) * pg.scale) + 1;
  const py1 = Math.min(pg.maskHeight - 1, Math.ceil((pb.y + pb.height) * pg.scale) + 1);
  const wrap = !!g.frame;
  const pts = pg.tileSize;
  const pch = pg.channels;
  const n = Math.min(ch, pch);
  const sum = new Float64Array(n);
  const touched = new Set<number>();
  let written = 0;
  let bx0 = Infinity;
  let by0 = Infinity;
  let bx1 = -Infinity;
  let by1 = -Infinity;
  for (let py = py0; py <= py1; py++) {
    for (let px = px0; px <= px1; px++) {
      const sx = wrap ? ((px % pg.maskWidth) + pg.maskWidth) % pg.maskWidth : px;
      if (sx < 0 || sx >= pg.maskWidth) continue;
      // Centre of the parent px in child mask px; it must fall in THIS child tile.
      const cx = (px + 0.5) / pg.scale;
      const cy = (py + 0.5) / pg.scale;
      const c0 = toChild(g, cx, cy);
      const ccx = c0.x * cg.scale;
      const ccy = c0.y * cg.scale;
      if (ccx < x0 || ccx >= x1 || ccy < y0 || ccy >= y1) continue;
      // Footprint half size in child mask px (local derivative: exact for a rect, per px for a frame).
      let hx: number;
      let hy: number;
      if (g.frame) {
        const ax = toChild(g, cx + 0.5 / pg.scale, cy);
        const ay = toChild(g, cx, cy + 0.5 / pg.scale);
        hx = Math.max(Math.abs(ax.x - c0.x), Math.abs(ay.x - c0.x)) * cg.scale;
        hy = Math.max(Math.abs(ax.y - c0.y), Math.abs(ay.y - c0.y)) * cg.scale;
      } else {
        const { sx: kx, sy: ky } = childScale(g.rect, g.child);
        hx = (0.5 / pg.scale) * kx * cg.scale;
        hy = (0.5 / pg.scale) * ky * cg.scale;
      }
      let bx = Math.round(ccx - hx);
      let ex = Math.round(ccx + hx);
      let by = Math.round(ccy - hy);
      let ey = Math.round(ccy + hy);
      if (ex <= bx) ex = bx + 1;
      if (ey <= by) ey = by + 1;
      bx = Math.max(0, bx);
      by = Math.max(0, by);
      ex = Math.min(cg.maskWidth, ex);
      ey = Math.min(cg.maskHeight, ey);
      if (ex <= bx || ey <= by) continue;
      let hit = false;
      for (let y = by; y < ey && !hit; y++) for (let x = bx; x < ex; x++) if (isEdited(x, y)) {
        hit = true;
        break;
      }
      if (!hit) continue;
      sum.fill(0);
      const cnt = (ex - bx) * (ey - by);
      for (let y = by; y < ey; y++) for (let x = bx; x < ex; x++) for (let c = 0; c < n; c++) sum[c] += readPx(child, cg, x, y, c);
      // Write.
      const ptx = Math.floor(sx / pts);
      const pty = Math.floor(py / pts);
      const pk = tileKey(ptx, pty);
      let tile = parent.get(pk);
      if (!owned.has(pk)) {
        tile = tile ? tile.slice() : new Uint8Array(pts * pts * pch);
        parent.set(pk, tile);
        owned.add(pk);
      } else if (!tile) {
        tile = new Uint8Array(pts * pts * pch);
        parent.set(pk, tile);
      }
      const o = ((py - pty * pts) * pts + (sx - ptx * pts)) * pch;
      for (let c = 0; c < n; c++) {
        const v = Math.floor((sum[c] + cnt / 2) / cnt);
        const cur = tile![o + c];
        tile![o + c] = inp.op === 'replace' ? v : inp.op === 'max' ? Math.max(cur, v) : (cur + v + 1) >> 1;
      }
      touched.add(pk);
      written++;
      if (px < bx0) bx0 = px;
      if (px > bx1) bx1 = px;
      if (py < by0) by0 = py;
      if (py > by1) by1 = py;
    }
  }
  const bbox = written ? { x: bx0 / pg.scale, y: by0 / pg.scale, width: (bx1 + 1 - bx0) / pg.scale, height: (by1 + 1 - by0) / pg.scale } : null;
  return { touched: [...touched], written, edited, bbox };
}

/** Drop tiles that became all zero (an empty tile is not stored). */
export function pruneEmpty(tiles: Tiles, keys: Iterable<number>): void {
  for (const k of keys) {
    const t = tiles.get(k);
    if (t && isZero(t)) tiles.delete(k);
  }
}

/** A change whose footprint in an ancestor is under this many px is "too small for" it. */
export const MIN_RASTER_EXTENT_PX = 1;
/** A NEW child path / territory goes up only if it spans at least this in the parent. */
export const MIN_NEW_ITEM_EXTENT_PX = 2;

/** Largest side, in parent px, of a child-px box. */
export function extentInParent(g: LinkGeom, box: Rect): number {
  const b = childBoxInParent(g, box);
  return Math.max(b.width, b.height);
}

/** A small preview of a tile (nearest sampling), `size`² x channels. */
export function tileThumb(tile: Uint8Array | null | undefined, geom: Pick<StoreGeom, 'tileSize' | 'channels'>, size = 96): Uint8Array {
  const ch = geom.channels;
  const out = new Uint8Array(size * size * ch);
  if (!tile) return out;
  const ts = geom.tileSize;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const sx = Math.floor(((x + 0.5) / size) * ts);
      const sy = Math.floor(((y + 0.5) / size) * ts);
      const i = (sy * ts + sx) * ch;
      for (let c = 0; c < ch; c++) out[(y * size + x) * ch + c] = tile[i + c];
    }
  return out;
}

// ---------------------------------------------------------------------------- vectors

/** A `sync.items` value starting with this marks a CHILD-ONLY item (too small for the parent, or
 * on a layer the parent lacks) as last seen with the hash after it: it is re-checked only once it
 * changes, and never treated as a copy of a parent item. */
export const LOCAL_ITEM = 'new:';
export const isLocalItem = (b: string | undefined): boolean => !!b && b.startsWith(LOCAL_ITEM);

const round2 = (v: number) => Math.round(v * 100) / 100;

function stable(v: unknown): unknown {
  if (typeof v === 'number') return round2(v);
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      if (k === 'detailProjectId') continue;
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) out[k] = stable(x);
    }
    return out;
  }
  return v;
}

/** Stable hash of a vector item in ITS map's px: numbers rounded to 1/100 px (so a down-and-up
 * mapping's float noise is not an edit), key order ignored, the territory's own detail link left
 * out (it never comes down). */
export function itemHash(item: object): string {
  const s = JSON.stringify(stable(item));
  const bytes = new TextEncoder().encode(s);
  return hashBytes(bytes).toString(16).padStart(8, '0') + hashBytes(bytes, 0x2545f491).toString(16).padStart(8, '0');
}

const mapPts = (pts: readonly number[], fn: (x: number, y: number) => Pt): number[] => {
  const out = new Array<number>(pts.length);
  for (let i = 0; i + 1 < pts.length; i += 2) {
    const p = fn(pts[i], pts[i + 1]);
    out[i] = p.x;
    out[i + 1] = p.y;
  }
  return out;
};

export function pathDown(p: PathItem, g: LinkGeom): PathItem {
  return { ...p, points: mapPts(p.points, (x, y) => toChild(g, x, y)), width: p.width * linkScale(g) };
}

export function pathUp(p: PathItem, g: LinkGeom): PathItem {
  return { ...p, points: mapPts(p.points, (x, y) => toParent(g, x, y)), width: p.width / linkScale(g) };
}

export function regionDown(r: RegionItem, g: LinkGeom): RegionItem {
  const { detailProjectId: _d, ...rest } = r;
  void _d;
  return { ...rest, points: mapPts(r.points, (x, y) => toChild(g, x, y)), borderWidth: r.borderWidth * linkScale(g) };
}

/** Up keeps the PARENT's own detail-map link (it never came down). */
export function regionUp(r: RegionItem, g: LinkGeom, parentItem?: RegionItem): RegionItem {
  const out: RegionItem = { ...r, points: mapPts(r.points, (x, y) => toParent(g, x, y)), borderWidth: r.borderWidth / linkScale(g) };
  delete out.detailProjectId;
  if (parentItem?.detailProjectId) out.detailProjectId = parentItem.detailProjectId;
  return out;
}

/** Does a parent-px polyline touch the child's area? */
export function touchesChild(points: readonly number[], g: LinkGeom): boolean {
  if (!g.frame) return pointsTouchRect(points, g.rect);
  const b = frameBounds(g.frame);
  const W = g.parent.width;
  return pointsTouchRect(points, b) || pointsTouchRect(points, { ...b, x: b.x - W }) || pointsTouchRect(points, { ...b, x: b.x + W });
}

function pointsBox(points: readonly number[]): Rect {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i + 1 < points.length; i += 2) {
    x0 = Math.min(x0, points[i]);
    x1 = Math.max(x1, points[i]);
    y0 = Math.min(y0, points[i + 1]);
    y1 = Math.max(y1, points[i + 1]);
  }
  return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
}

export interface VectorSide {
  paths: readonly PathItem[];
  regions: readonly RegionItem[];
}

/** Items the child and the parent share by id that the base does not know yet - what a detail
 * map was created with (creation leaves `items` empty) - are adopted as synced, as the child
 * holds them. Returns the new items map (or `baseItems` itself when nothing was adopted). */
export function adoptCopiedItems(child: VectorSide, parent: VectorSide, baseItems: Record<string, string>): Record<string, string> {
  const ids = new Set<string>([...parent.paths.map((p) => p.id), ...parent.regions.map((r) => r.id)]);
  let out: Record<string, string> | null = null;
  for (const it of [...child.paths, ...child.regions]) {
    if (baseItems[it.id] !== undefined || !ids.has(it.id)) continue;
    out ??= { ...baseItems };
    out[it.id] = itemHash(it);
  }
  return out ?? baseItems;
}

export interface FlowDownVectors {
  paths: VectorDelta<PathItem>;
  regions: VectorDelta<RegionItem>;
  /** The new `sync.items`. */
  items: Record<string, string>;
  /** Changed on both maps: the child keeps its own. */
  kept: string[];
}

/** Flow down for paths and territories, by id. */
export function flowDownVectors(parent: VectorSide, child: VectorSide, g: LinkGeom, baseItems: Record<string, string>, childLayers?: ReadonlySet<string>): FlowDownVectors {
  const items = { ...baseItems };
  const kept: string[] = [];
  const paths: VectorDelta<PathItem> = { put: [], remove: [] };
  const regions: VectorDelta<RegionItem> = { put: [], remove: [] };
  const childPaths = new Map(child.paths.map((p) => [p.id, p]));
  const childRegions = new Map(child.regions.map((r) => [r.id, r]));
  const seen = new Set<string>();
  const step = <T extends { id: string; points: number[] }>(list: readonly T[], mine: Map<string, T>, down: (t: T) => T, delta: VectorDelta<T>, layerOk: (t: T) => boolean) => {
    for (const p of list) {
      const b = baseItems[p.id];
      if (b === undefined && !touchesChild(p.points, g)) continue;
      seen.add(p.id);
      const d = down(p);
      const h = itemHash(d);
      const c = mine.get(p.id);
      if (b === undefined) {
        // New on the parent: it comes down unless the child already has something by that id.
        if (!c && layerOk(p)) {
          delta.put.push(d);
          items[p.id] = h;
        }
        continue;
      }
      const parentChanged = h !== b;
      const childChanged = c ? itemHash(c) !== b : true;
      if (!parentChanged) continue;
      if (childChanged) kept.push(p.id);
      else {
        delta.put.push(d);
        items[p.id] = h;
      }
    }
  };
  step(parent.paths, childPaths, (p) => pathDown(p, g), paths, (p) => !childLayers || childLayers.has(p.layer));
  step(parent.regions, childRegions, (r) => regionDown(r, g), regions, (r) => !childLayers || childLayers.has(r.layer));
  // Deleted on the parent: gone from the child too, unless the child changed it.
  for (const [id, b] of Object.entries(baseItems)) {
    if (seen.has(id) || isLocalItem(b)) continue;
    const cp = childPaths.get(id);
    const cr = childRegions.get(id);
    const c = cp ?? cr;
    if (!c) {
      delete items[id];
      continue;
    }
    if (itemHash(c) !== b) {
      kept.push(id);
      continue;
    }
    if (cp) paths.remove.push(id);
    else regions.remove.push(id);
    delete items[id];
  }
  return { paths, regions, items, kept };
}

export interface VectorPushChange {
  /** `v:<coll>:<id>` - the decision key. */
  id: string;
  coll: 'paths' | 'regions';
  itemId: string;
  op: 'put' | 'remove';
  /** The item in PARENT px (put). */
  item?: PathItem | RegionItem;
  /** The parent's own current item, mapped into CHILD px (what 'Keep parent' puts back). */
  parentDown?: PathItem | RegionItem;
  clash: boolean;
  isNew: boolean;
  tooSmall: boolean;
  /** "Territory “Varn”", "Path". */
  what: string;
}

/** Push up for paths and territories, by id: changed / new / deleted child items. `onlyIds`
 * limits it (a higher level of the chain pushes only what this run changed). New items need a
 * layer the parent has and an extent >= MIN_NEW_ITEM_EXTENT_PX in it. */
export function pushVectors(child: VectorSide, parent: VectorSide, g: LinkGeom, baseItems: Record<string, string>, parentLayerIds: ReadonlySet<string>, onlyIds?: ReadonlySet<string>): VectorPushChange[] {
  const out: VectorPushChange[] = [];
  const pPaths = new Map(parent.paths.map((p) => [p.id, p]));
  const pRegions = new Map(parent.regions.map((r) => [r.id, r]));
  const childIds = new Set<string>();
  const what = (coll: 'paths' | 'regions', it: PathItem | RegionItem) => (coll === 'regions' ? ((it as RegionItem).name ? `Territory “${(it as RegionItem).name}”` : 'Territory') : 'Path');
  const one = (coll: 'paths' | 'regions', c: PathItem | RegionItem) => {
    childIds.add(c.id);
    if (onlyIds && !onlyIds.has(c.id)) return;
    let b: string | undefined = baseItems[c.id];
    if (isLocalItem(b)) {
      if (b === LOCAL_ITEM + itemHash(c)) return;
      b = undefined;
    }
    const p = coll === 'paths' ? pPaths.get(c.id) : pRegions.get(c.id);
    const up = coll === 'paths' ? pathUp(c as PathItem, g) : regionUp(c as RegionItem, g, p as RegionItem | undefined);
    if (b === undefined) {
      if (p) return;
      if (!parentLayerIds.has(c.layer)) {
        out.push({ id: `v:${coll}:${c.id}`, coll, itemId: c.id, op: 'put', clash: false, isNew: true, tooSmall: true, what: coll === 'paths' ? 'New path' : 'New territory' });
        return;
      }
      const box = pointsBox(up.points);
      const small = Math.max(box.width, box.height) < MIN_NEW_ITEM_EXTENT_PX;
      out.push({ id: `v:${coll}:${c.id}`, coll, itemId: c.id, op: 'put', item: up, clash: false, isNew: true, tooSmall: small, what: coll === 'paths' ? 'New path' : 'New territory' });
      return;
    }
    if (itemHash(c) === b) return;
    const pd = p ? (coll === 'paths' ? pathDown(p as PathItem, g) : regionDown(p as RegionItem, g)) : undefined;
    const parentChanged = pd ? itemHash(pd) !== b : true;
    out.push({ id: `v:${coll}:${c.id}`, coll, itemId: c.id, op: 'put', item: up, ...(pd ? { parentDown: pd } : {}), clash: parentChanged, isNew: false, tooSmall: false, what: what(coll, c) });
  };
  for (const c of child.paths) one('paths', c);
  for (const c of child.regions) one('regions', c);
  for (const [id, b] of Object.entries(baseItems)) {
    if (childIds.has(id) || isLocalItem(b) || (onlyIds && !onlyIds.has(id))) continue;
    const p = pPaths.get(id);
    const r = pRegions.get(id);
    const it = p ?? r;
    if (!it) continue;
    const coll = p ? 'paths' : 'regions';
    const pd = p ? pathDown(p, g) : regionDown(r!, g);
    out.push({ id: `v:${coll}:${id}`, coll, itemId: id, op: 'remove', parentDown: pd, clash: itemHash(pd) !== b, isNew: false, tooSmall: false, what: `${what(coll, it)} removed` });
  }
  return out;
}

// ---------------------------------------------------------------------------- the plan

export type SyncDecision = 'parent' | 'child' | 'merge';

export interface ClashPreview {
  /** Both tiles thumbnailed in the CHILD's geometry (the parent one = its fresh resample). */
  parent: Uint8Array;
  child: Uint8Array;
  size: number;
  channels: 1 | 4;
  layerKind: Layer['kind'];
}

export interface SyncChange {
  /** Decision key; stable between planning and applying. */
  id: string;
  /** 1 = the parent, 2 = its parent, ... */
  level: number;
  kind: 'raster' | 'vector' | 'names';
  /** What changed, for people ("Land", "Territory “Varn”"). */
  what: string;
  clash: boolean;
  /** Too small to show at this level: not written, and the chain stops for it here. */
  tooSmall: boolean;
  /** Raster clashes can merge; vector clashes cannot. */
  mergeable: boolean;
  /** Where, in this level's image px. */
  bbox?: Rect;
  preview?: ClashPreview;
}

export interface LevelPlan {
  level: number;
  projectId: string;
  name: string;
  changes: SyncChange[];
}

export interface PushPlan {
  child: { projectId: string; name: string };
  /** The chain above the child, nearest first. */
  chain: Array<{ projectId: string; name: string }>;
  levels: LevelPlan[];
}

export const planClashes = (plan: PushPlan): SyncChange[] => plan.levels.flatMap((l) => l.changes.filter((c) => c.clash && !c.tooSmall));
/** Maps that would actually be written. */
export const planMapsToUpdate = (plan: PushPlan): number => plan.levels.filter((l) => l.changes.some((c) => !c.tooSmall)).length;
export const planIsEmpty = (plan: PushPlan): boolean => !plan.levels.some((l) => l.changes.some((c) => !c.tooSmall));

export interface PushRow {
  key: string;
  what: string;
  /** Map names it goes into, nearest first. */
  into: string[];
  /** The first map it is too small for (the chain stops there), if any. */
  tooSmallFor: string | null;
  clash: SyncChange | null;
  /** Its map, for a clash row. */
  clashMap?: string;
}

/** The dialog's rows: one per kind of non-clashing change (grouped by `what` across the chain),
 * then one per clash. */
export function planRows(plan: PushPlan): PushRow[] {
  const rows = new Map<string, PushRow>();
  const out: PushRow[] = [];
  for (const l of plan.levels) {
    for (const c of l.changes) {
      if (c.clash && !c.tooSmall) {
        out.push({ key: `clash:${c.id}:${l.level}`, what: c.what, into: [l.name], tooSmallFor: null, clash: c, clashMap: l.name });
        continue;
      }
      let r = rows.get(c.what);
      if (!r) rows.set(c.what, (r = { key: `row:${c.what}`, what: c.what, into: [], tooSmallFor: null, clash: null }));
      if (c.tooSmall) {
        if (!r.tooSmallFor) r.tooSmallFor = l.name;
      } else if (!r.into.includes(l.name)) r.into.push(l.name);
    }
  }
  return [...[...rows.values()].filter((r) => r.into.length || r.tooSmallFor), ...out];
}

/** "Goes into Lowmarch, Varn and Aerth" / "Goes into Lowmarch only (too small for Varn)". */
export function rowDestination(r: PushRow): string {
  if (!r.into.length) return r.tooSmallFor ? `Too small for ${r.tooSmallFor}` : '';
  const list = r.into.length === 1 ? r.into[0] : `${r.into.slice(0, -1).join(', ')} and ${r.into[r.into.length - 1]}`;
  if (r.tooSmallFor) return `Goes into ${list} only (too small for ${r.tooSmallFor})`;
  return `Goes into ${list}`;
}
