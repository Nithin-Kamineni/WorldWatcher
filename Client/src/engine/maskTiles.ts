/** Sparse raster mask tiles - the CPU copy of a land / paint mask (Plan/04 §4.1).
 *
 * An 8192² map stores its masks at 1:2 (a 4096² grid of bytes), cut into 512² tiles that only
 * exist once something is painted on them. An empty map costs nothing; a fully painted one
 * costs 16 MB per mask.
 *
 * WHY THE BRUSH RASTERISES HERE AND NOT ON THE GPU. The plan sketched GPU dabs into a render
 * texture. A 256 px dab at 1:2 touches ~13k bytes here - well under a millisecond - and doing it
 * on the CPU means the CPU copy is ALWAYS the truth: a context loss (charter S4) re-uploads it
 * with no readback, and undo snapshots are a byte copy. The GPU only ever receives uploads of
 * dirty tiles, once per frame. Measured in the Phase 0 spike (checklist ED0).
 *
 * Pure: no DOM, no Pixi. `maskTiles.test.ts` covers it. */
import { sampleDabTip, type DabTip } from './dabTip';
import { SphereCap } from './sphereCap';

export interface MaskTilesOptions {
  /** Side of a square world in px (shorthand for width = height = worldSize). */
  worldSize?: number;
  /** World size in px, for maps that are not square (an 8192x4096 atlas is the default). */
  width?: number;
  height?: number;
  /** Mask px per world px (0.5 = 1:2). */
  scale: number;
  /** Side of one tile in mask px. */
  tileSize: number;
  /** Bytes per mask px: 1 (R8 masks - the default, and every land / paint mask before Phase 3)
   * or 4 (RGBA8 colour paint, premultiplied - editor/core/paint/colourLayer.ts). With 4, tiles
   * are tileSize² * 4 bytes, interleaved RGBA, and `readRegion` / `writeRegion` move w * h * 4
   * bytes; `stampDab` and `sample` stay R8-only (a 4-channel store ignores dabs). */
  channels?: 1 | 4;
}

export const DEFAULT_MASK_OPTIONS: MaskTilesOptions = { worldSize: 8192, scale: 0.5, tileSize: 512 };

/** 'add' / 'erase' are ceilings (max / min towards the dab's coverage: painting a mask). AU5's
 * 'raise' / 'lower' ACCUMULATE (a height map): each dab adds or removes up to DAB_RAISE_STEP x its
 * coverage, so passing over a spot again builds a hill. */
export type DabMode = 'add' | 'erase' | 'raise' | 'lower';

/** Height a full-strength 'raise' / 'lower' dab moves a pixel by, of 255. */
export const DAB_RAISE_STEP = 24;

/** One pixel's new value under a dab of coverage `a` (0..1, strength included). */
export function dabNext(mode: DabMode, old: number, a: number): number {
  if (mode === 'add') return Math.max(old, Math.round(a * 255));
  if (mode === 'erase') return Math.min(old, Math.round((1 - a) * 255));
  const step = Math.round(a * DAB_RAISE_STEP);
  return mode === 'raise' ? Math.min(255, old + step) : Math.max(0, old - step);
}

export interface Dab {
  /** World px. */
  x: number;
  y: number;
  /** World px. */
  radius: number;
  /** 0..1: how much of the radius is solid before the falloff starts. */
  hardness: number;
  mode: DabMode;
  /** 0..1 */
  strength: number;
  /** Optional ragged edge (the land brush's "roughness", 0..1): the falloff distance is pushed
   * in or out by up to 40% of the radius times `noise(worldX, worldY)` (-1..1). Only pixels near
   * the edge evaluate the noise, so a big brush stays cheap. Pass a seeded, world-space noise to
   * keep a stroke deterministic. */
  roughness?: number;
  noise?: (wx: number, wy: number) => number;
  /** Phase 9 custom brush tip (engine/dabTip.ts): replaces the round falloff (hardness and
   * roughness are ignored); `cos` / `sin` rotate it. */
  tip?: DabTip;
  cos?: number;
  sin?: number;
  /** Plan/10 §4.6 (GLB6): horizontal stretch of the dab, rx / ry (>= 1). A round dab placed on
   * the globe at latitude φ is an ellipse in the equirect image, rx = r / cos φ, ry = r
   * (`editor/core/globe/globeBrush.ts`). Absent or 1 = the round dab, byte-identical. */
  stretchX?: number;
  /** Plan/10 GLB-S3: the exact spherical cap instead of the latitude ellipse - every pixel whose
   * great-circle distance from (x, y) is <= radius, the store's own width / height taken as the
   * equirect map (W = 360°, H = 180°; engine/sphereCap.ts). Wins over `stretchX`. Pixels are
   * limited to one period around the centre, so a seam copy (x +- W) never writes the same
   * pixel twice. */
  sphere?: boolean;
}

/** How `writeRegion` combines a source value with what is there. */
export type RegionOp = 'set' | 'max' | 'min';

export const tileKey = (tx: number, ty: number): number => ty * 65536 + tx;
export const tileCoords = (key: number): [number, number] => [key % 65536, Math.floor(key / 65536)];

/** Built-in dirty channels: the renderer, the distance-field worker, autosave, and the globe
 * view's texture (Plan/10 GLB5: which parts of the whole-map globe texture to redraw). Each drains
 * at its own pace, so one consumer never steals another's notifications. */
export type DirtyChannel = 'render' | 'field' | 'save' | 'globe';
const CHANNELS: DirtyChannel[] = ['render', 'field', 'save', 'globe'];

export class SparseMaskTiles {
  /** The longer side, in world px. */
  readonly worldSize: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly tileSize: number;
  /** Bytes per mask px (1 = R8, 4 = RGBA8). */
  readonly channels: 1 | 4;
  /** Bytes in one tile: tileSize² * channels. */
  readonly tileBytes: number;
  /** Tiles across and down. */
  readonly tilesX: number;
  readonly tilesY: number;
  /** max(tilesX, tilesY) - kept for square-world callers (the Phase 0 spike). */
  readonly tilesPerSide: number;
  /** World px covered by one tile. */
  readonly tileWorldSize: number;
  private readonly tiles = new Map<number, Uint8Array>();
  private readonly dirty: Record<DirtyChannel, Set<number>> = { render: new Set(), field: new Set(), save: new Set(), globe: new Set() };
  /** Bumped on every change. */
  version = 0;
  /** Called once per dab per tile, BEFORE the dab writes to it, with the tile as it is (or
   * undefined when it does not exist yet). A raster command hooks this to snapshot "before"
   * bytes on first touch (Plan/04 §3.3) without the tile store knowing about undo. */
  beforeWrite: ((key: number, existing: Uint8Array | undefined) => void) | null = null;

  constructor(opts: MaskTilesOptions = DEFAULT_MASK_OPTIONS) {
    this.width = opts.width ?? opts.worldSize ?? 8192;
    this.height = opts.height ?? opts.worldSize ?? 8192;
    this.worldSize = Math.max(this.width, this.height);
    this.scale = opts.scale;
    this.tileSize = opts.tileSize;
    this.channels = opts.channels ?? 1;
    this.tileBytes = opts.tileSize * opts.tileSize * this.channels;
    this.tilesX = Math.ceil(Math.ceil(this.width * opts.scale) / opts.tileSize);
    this.tilesY = Math.ceil(Math.ceil(this.height * opts.scale) / opts.tileSize);
    this.tilesPerSide = Math.max(this.tilesX, this.tilesY);
    this.tileWorldSize = opts.tileSize / opts.scale;
  }

  /** Every tile, for serialisation. */
  entries(): IterableIterator<[number, Uint8Array]> {
    return this.tiles.entries();
  }

  /** Remove a tile (undo back to "nothing painted here"). */
  deleteTile(key: number): void {
    if (this.tiles.delete(key)) this.markDirty(key);
  }

  /** Install a tile by key, or remove it with null. */
  putTile(key: number, data: Uint8Array | null): void {
    if (data === null) this.deleteTile(key);
    else this.setTile(...tileCoords(key), data);
  }

  get tileCount(): number {
    return this.tiles.size;
  }

  get byteSize(): number {
    return this.tiles.size * this.tileBytes;
  }

  getTile(tx: number, ty: number): Uint8Array | undefined {
    return this.tiles.get(tileKey(tx, ty));
  }

  getTileByKey(key: number): Uint8Array | undefined {
    return this.tiles.get(key);
  }

  keys(): IterableIterator<number> {
    return this.tiles.keys();
  }

  /** Install a tile wholesale (document load, undo, worker results). */
  setTile(tx: number, ty: number, data: Uint8Array): void {
    if (data.length !== this.tileBytes) throw new Error(`tile must be ${this.tileSize}² x ${this.channels} bytes`);
    const key = tileKey(tx, ty);
    this.tiles.set(key, data);
    this.markDirty(key);
  }

  private markDirty(key: number): void {
    for (const c of CHANNELS) this.dirty[c].add(key);
    this.version++;
  }

  /** Keys changed since this channel last drained (deleted tiles included). */
  drain(channel: DirtyChannel): number[] {
    const set = this.dirty[channel];
    const keys = [...set];
    set.clear();
    return keys;
  }

  /** Put keys back on a channel - a save that failed must retry them. */
  requeue(channel: DirtyChannel, keys: Iterable<number>): void {
    for (const k of keys) this.dirty[channel].add(k);
  }

  hasDirty(channel: DirtyChannel): boolean {
    return this.dirty[channel].size > 0;
  }

  drainDirty(): number[] {
    return this.drain('render');
  }

  drainDirtyForField(): number[] {
    return this.drain('field');
  }

  /** Mark every existing tile dirty for the renderer - after a context loss, the GPU has nothing. */
  markAllDirty(): void {
    for (const key of this.tiles.keys()) this.dirty.render.add(key);
    this.version++;
  }

  /** Stamp one dab. Returns the keys of the tiles it changed. An erase never creates a tile. */
  stampDab(dab: Dab): number[] {
    if (this.channels !== 1) return []; // RGBA colour paint dabs through paint/colourBrush.ts
    if (dab.sphere) return this.stampSphereDab(dab);
    if (dab.stretchX !== undefined && dab.stretchX !== 1 && dab.stretchX > 0) return this.stampEllipseDab(dab, dab.stretchX);
    if (dab.tip) return this.stampTipDab(dab, dab.tip);
    const s = this.scale;
    const cx = dab.x * s;
    const cy = dab.y * s;
    const r = Math.max(0.5, dab.radius * s);
    const noise = dab.noise && dab.roughness ? dab.noise : null;
    const band = noise ? r * 0.4 * Math.min(1, Math.max(0, dab.roughness!)) : 0;
    const x0 = Math.max(0, Math.floor(cx - r - band));
    const y0 = Math.max(0, Math.floor(cy - r - band));
    const x1 = Math.min(Math.ceil(this.width * s) - 1, Math.ceil(cx + r + band));
    const y1 = Math.min(Math.ceil(this.height * s) - 1, Math.ceil(cy + r + band));
    if (x1 < x0 || y1 < y0) return [];

    const ts = this.tileSize;
    const hard = Math.min(0.999, Math.max(0, dab.hardness));
    const strength = Math.min(1, Math.max(0, dab.strength));
    const solid = r * hard;
    const fall = Math.max(1e-6, r - solid);
    const changed: number[] = [];

    for (let ty = Math.floor(y0 / ts); ty <= Math.floor(y1 / ts); ty++) {
      for (let tx = Math.floor(x0 / ts); tx <= Math.floor(x1 / ts); tx++) {
        const key = tileKey(tx, ty);
        let tile = this.tiles.get(key);
        if (!tile && (dab.mode === 'erase' || dab.mode === 'lower')) continue;
        this.beforeWrite?.(key, tile);
        const created = !tile;
        if (!tile) {
          tile = new Uint8Array(ts * ts);
          this.tiles.set(key, tile);
        }
        const ox = tx * ts;
        const oy = ty * ts;
        const lx0 = Math.max(x0, ox) - ox;
        const ly0 = Math.max(y0, oy) - oy;
        const lx1 = Math.min(x1, ox + ts - 1) - ox;
        const ly1 = Math.min(y1, oy + ts - 1) - oy;
        let touched = false;
        for (let ly = ly0; ly <= ly1; ly++) {
          const dy = oy + ly + 0.5 - cy;
          const row = ly * ts;
          for (let lx = lx0; lx <= lx1; lx++) {
            const dx = ox + lx + 0.5 - cx;
            let d = Math.sqrt(dx * dx + dy * dy);
            if (noise) {
              if (d - band >= r) continue;
              if (d + band > solid) d += band * noise((ox + lx + 0.5) / s, (oy + ly + 0.5) / s);
              if (d < 0) d = 0;
            }
            if (d >= r) continue;
            let a = d <= solid ? 1 : 1 - (d - solid) / fall;
            a = a * a * (3 - 2 * a) * strength; // smoothstep falloff
            const i = row + lx;
            const old = tile[i];
            const next = dabNext(dab.mode, old, a);
            if (next !== old) {
              tile[i] = next;
              touched = true;
            }
          }
        }
        if (touched) {
          this.markDirty(key);
          changed.push(key);
        } else if (created) {
          this.tiles.delete(key); // a dab that wrote nothing must not leave an empty tile behind
        }
      }
    }
    return changed;
  }

  /** `stampDab` with a custom tip (Phase 9): the same add (max) / erase (min) rule and tile
   * bookkeeping, alpha = tip(offset / radius) x strength. Kept apart so the round dab's loop is
   * untouched (its golden bytes and speed). */
  private stampTipDab(dab: Dab, tip: DabTip): number[] {
    const s = this.scale;
    const cx = dab.x * s;
    const cy = dab.y * s;
    const r = Math.max(0.5, dab.radius * s);
    const x0 = Math.max(0, Math.floor(cx - r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const x1 = Math.min(Math.ceil(this.width * s) - 1, Math.ceil(cx + r));
    const y1 = Math.min(Math.ceil(this.height * s) - 1, Math.ceil(cy + r));
    if (x1 < x0 || y1 < y0) return [];
    const ts = this.tileSize;
    const strength = Math.min(1, Math.max(0, dab.strength));
    const cos = dab.cos ?? 1;
    const sin = dab.sin ?? 0;
    const changed: number[] = [];
    for (let ty = Math.floor(y0 / ts); ty <= Math.floor(y1 / ts); ty++) {
      for (let tx = Math.floor(x0 / ts); tx <= Math.floor(x1 / ts); tx++) {
        const key = tileKey(tx, ty);
        let tile = this.tiles.get(key);
        if (!tile && (dab.mode === 'erase' || dab.mode === 'lower')) continue;
        this.beforeWrite?.(key, tile);
        const created = !tile;
        if (!tile) {
          tile = new Uint8Array(ts * ts);
          this.tiles.set(key, tile);
        }
        const ox = tx * ts;
        const oy = ty * ts;
        let touched = false;
        for (let ly = Math.max(y0, oy) - oy; ly <= Math.min(y1, oy + ts - 1) - oy; ly++) {
          const ny = (oy + ly + 0.5 - cy) / r;
          for (let lx = Math.max(x0, ox) - ox; lx <= Math.min(x1, ox + ts - 1) - ox; lx++) {
            const a = sampleDabTip(tip, (ox + lx + 0.5 - cx) / r, ny, cos, sin) * strength;
            if (a <= 0) continue;
            const i = ly * ts + lx;
            const old = tile[i];
            const next = dabNext(dab.mode, old, a);
            if (next !== old) {
              tile[i] = next;
              touched = true;
            }
          }
        }
        if (touched) {
          this.markDirty(key);
          changed.push(key);
        } else if (created) {
          this.tiles.delete(key);
        }
      }
    }
    return changed;
  }

  /** `stampDab` stretched horizontally by `stretch` (Plan/10 §4.6, GLB6: a round dab on the
   * globe is an ellipse in the equirect image, rx = r x stretch, ry = r). Every pixel's offset
   * is measured with dx / stretch, so the round falloff, the roughness band (noise at the
   * pixel's own world position, as the round dab) and a custom tip all keep their look on the
   * sphere. The same add (max) / erase (min) rule and tile bookkeeping as `stampDab`; kept apart
   * so the round dab's loop and bytes are untouched. */
  private stampEllipseDab(dab: Dab, stretch: number): number[] {
    const s = this.scale;
    const cx = dab.x * s;
    const cy = dab.y * s;
    const r = Math.max(0.5, dab.radius * s);
    const tip = dab.tip ?? null;
    const noise = !tip && dab.noise && dab.roughness ? dab.noise : null;
    const band = noise ? r * 0.4 * Math.min(1, Math.max(0, dab.roughness!)) : 0;
    const ext = r + band;
    const x0 = Math.max(0, Math.floor(cx - ext * stretch));
    const y0 = Math.max(0, Math.floor(cy - ext));
    const x1 = Math.min(Math.ceil(this.width * s) - 1, Math.ceil(cx + ext * stretch));
    const y1 = Math.min(Math.ceil(this.height * s) - 1, Math.ceil(cy + ext));
    if (x1 < x0 || y1 < y0) return [];
    const ts = this.tileSize;
    const hard = Math.min(0.999, Math.max(0, dab.hardness));
    const strength = Math.min(1, Math.max(0, dab.strength));
    const solid = r * hard;
    const fall = Math.max(1e-6, r - solid);
    const cos = dab.cos ?? 1;
    const sin = dab.sin ?? 0;
    const inv = 1 / stretch;
    const changed: number[] = [];
    for (let ty = Math.floor(y0 / ts); ty <= Math.floor(y1 / ts); ty++) {
      for (let tx = Math.floor(x0 / ts); tx <= Math.floor(x1 / ts); tx++) {
        const key = tileKey(tx, ty);
        let tile = this.tiles.get(key);
        if (!tile && (dab.mode === 'erase' || dab.mode === 'lower')) continue;
        this.beforeWrite?.(key, tile);
        const created = !tile;
        if (!tile) {
          tile = new Uint8Array(ts * ts);
          this.tiles.set(key, tile);
        }
        const ox = tx * ts;
        const oy = ty * ts;
        const lx0 = Math.max(x0, ox) - ox;
        const ly0 = Math.max(y0, oy) - oy;
        const lx1 = Math.min(x1, ox + ts - 1) - ox;
        const ly1 = Math.min(y1, oy + ts - 1) - oy;
        let touched = false;
        for (let ly = ly0; ly <= ly1; ly++) {
          const dy = oy + ly + 0.5 - cy;
          const row = ly * ts;
          for (let lx = lx0; lx <= lx1; lx++) {
            const dx = (ox + lx + 0.5 - cx) * inv;
            let a: number;
            if (tip) {
              a = sampleDabTip(tip, dx / r, dy / r, cos, sin) * strength;
              if (a <= 0) continue;
            } else {
              let d = Math.sqrt(dx * dx + dy * dy);
              if (noise) {
                if (d - band >= r) continue;
                if (d + band > solid) d += band * noise((ox + lx + 0.5) / s, (oy + ly + 0.5) / s);
                if (d < 0) d = 0;
              }
              if (d >= r) continue;
              a = d <= solid ? 1 : 1 - (d - solid) / fall;
              a = a * a * (3 - 2 * a) * strength; // smoothstep falloff
            }
            const i = row + lx;
            const old = tile[i];
            const next = dabNext(dab.mode, old, a);
            if (next !== old) {
              tile[i] = next;
              touched = true;
            }
          }
        }
        if (touched) {
          this.markDirty(key);
          changed.push(key);
        } else if (created) {
          this.tiles.delete(key);
        }
      }
    }
    return changed;
  }

  /** `stampDab` on the sphere (Plan/10 GLB-S3): the exact cap - a pixel's distance is its
   * great-circle distance from the centre in vertical mask px (`SphereCap`), so the round
   * falloff, the roughness band (noise at the pixel's own world position) and a custom tip (in
   * the cap's local east / south frame) look on the globe exactly as the round dab does flat,
   * at any latitude and over a pole. Same add (max) / erase (min) rule and tile bookkeeping;
   * kept apart so the round and ellipse dabs' bytes are untouched. */
  private stampSphereDab(dab: Dab): number[] {
    const s = this.scale;
    const r = Math.max(0.5, dab.radius * s);
    const tip = dab.tip ?? null;
    const noise = !tip && dab.noise && dab.roughness ? dab.noise : null;
    const band = noise ? r * 0.4 * Math.min(1, Math.max(0, dab.roughness!)) : 0;
    const cap = new SphereCap(dab.x * s, dab.y * s, r + band, this.width * s, this.height * s);
    const x0 = Math.max(0, cap.x0);
    const y0 = cap.y0;
    const x1 = Math.min(Math.ceil(this.width * s) - 1, cap.x1);
    const y1 = cap.y1;
    if (x1 < x0 || y1 < y0) return [];
    const ts = this.tileSize;
    const hard = Math.min(0.999, Math.max(0, dab.hardness));
    const strength = Math.min(1, Math.max(0, dab.strength));
    const solid = r * hard;
    const fall = Math.max(1e-6, r - solid);
    const cos = dab.cos ?? 1;
    const sin = dab.sin ?? 0;
    const hOuter = cap.havOf(tip ? r : r + band);
    // Inside this the alpha is 1 whatever the noise does (d + band <= solid).
    const hSolid = solid - band > 0 ? cap.havOf(solid - band) : -1;
    const changed: number[] = [];
    for (let ty = Math.floor(y0 / ts); ty <= Math.floor(y1 / ts); ty++) {
      for (let tx = Math.floor(x0 / ts); tx <= Math.floor(x1 / ts); tx++) {
        const key = tileKey(tx, ty);
        let tile = this.tiles.get(key);
        if (!tile && (dab.mode === 'erase' || dab.mode === 'lower')) continue;
        this.beforeWrite?.(key, tile);
        const created = !tile;
        if (!tile) {
          tile = new Uint8Array(ts * ts);
          this.tiles.set(key, tile);
        }
        const ox = tx * ts;
        const oy = ty * ts;
        const lx0 = Math.max(x0, ox) - ox;
        const ly0 = Math.max(y0, oy) - oy;
        const lx1 = Math.min(x1, ox + ts - 1) - ox;
        const ly1 = Math.min(y1, oy + ts - 1) - oy;
        let touched = false;
        for (let ly = ly0; ly <= ly1; ly++) {
          const py = oy + ly;
          const row = ly * ts;
          for (let lx = lx0; lx <= lx1; lx++) {
            const px = ox + lx;
            const h = cap.hav(px, py);
            if (!(h < hOuter)) continue;
            let a: number;
            if (tip) {
              const [ex, ey] = cap.offset(px, py);
              a = sampleDabTip(tip, ex / r, ey / r, cos, sin) * strength;
              if (a <= 0) continue;
            } else if (h <= hSolid) a = strength;
            else {
              let d = cap.distOfHav(h);
              if (noise) {
                if (d + band > solid) d += band * noise((px + 0.5) / s, (py + 0.5) / s);
                if (d < 0) d = 0;
              }
              if (d >= r) continue;
              a = d <= solid ? 1 : 1 - (d - solid) / fall;
              a = a * a * (3 - 2 * a) * strength; // smoothstep falloff
            }
            const i = row + lx;
            const old = tile[i];
            const next = dabNext(dab.mode, old, a);
            if (next !== old) {
              tile[i] = next;
              touched = true;
            }
          }
        }
        if (touched) {
          this.markDirty(key);
          changed.push(key);
        } else if (created) {
          this.tiles.delete(key);
        }
      }
    }
    return changed;
  }

  /** Read one mask value at a world point (0..255). Empty space reads 0. */
  sample(wx: number, wy: number): number {
    const mx = Math.floor(wx * this.scale);
    const my = Math.floor(wy * this.scale);
    if (mx < 0 || my < 0) return 0;
    const tile = this.tiles.get(tileKey(Math.floor(mx / this.tileSize), Math.floor(my / this.tileSize)));
    if (!tile) return 0;
    return tile[((my % this.tileSize) * this.tileSize + (mx % this.tileSize)) * this.channels];
  }

  // ---------------------------------------------------------------------------- regions
  // Non-dab writes (lasso fill/erase, copy/paste, mirror, the coast brush, whole-layer writes
  // like a generated landmass). All coordinates here are MASK px (world px * scale); every
  // write calls `beforeWrite` on first touch of a tile, so an open raster command captures it.

  /** Mask px across / down (the canvas, not the whole tiles). */
  get maskWidth(): number {
    return Math.ceil(this.width * this.scale);
  }

  get maskHeight(): number {
    return Math.ceil(this.height * this.scale);
  }

  /** Copy a mask-px rectangle out (row-major, w*h). Outside the canvas and empty tiles read 0. */
  readRegion(mx: number, my: number, w: number, h: number, out = new Uint8Array(w * h * this.channels)): Uint8Array {
    const ts = this.tileSize;
    const c = this.channels;
    const x0 = Math.max(0, mx);
    const y0 = Math.max(0, my);
    const x1 = Math.min(this.maskWidth, mx + w);
    const y1 = Math.min(this.maskHeight, my + h);
    if (out.length < w * h * c) throw new Error('readRegion: output too small');
    if (x1 <= x0 || y1 <= y0) return out;
    for (let ty = Math.floor(y0 / ts); ty <= Math.floor((y1 - 1) / ts); ty++) {
      for (let tx = Math.floor(x0 / ts); tx <= Math.floor((x1 - 1) / ts); tx++) {
        const tile = this.tiles.get(tileKey(tx, ty));
        if (!tile) continue;
        const ox = tx * ts;
        const oy = ty * ts;
        const ax = Math.max(x0, ox);
        const bx = Math.min(x1, ox + ts);
        const ay = Math.max(y0, oy);
        const by = Math.min(y1, oy + ts);
        for (let y = ay; y < by; y++) {
          const src = ((y - oy) * ts + (ax - ox)) * c;
          out.set(tile.subarray(src, src + (bx - ax) * c), ((y - my) * w + (ax - mx)) * c);
        }
      }
    }
    return out;
  }

  /** Write a mask-px rectangle `src` (row-major, w*h*channels) with `op`:
   *   'set' replaces, 'max' only raises (fill / add land), 'min' only lowers (erase).
   * Outside the canvas is clipped. A tile is created only if a non-zero value lands on it, and
   * a tile the write leaves all-zero is removed (nothing painted = no tile). Returns the keys
   * changed. */
  writeRegion(mx: number, my: number, w: number, h: number, src: Uint8Array, op: RegionOp = 'set'): number[] {
    const ts = this.tileSize;
    const x0 = Math.max(0, mx);
    const y0 = Math.max(0, my);
    const x1 = Math.min(this.maskWidth, mx + w);
    const y1 = Math.min(this.maskHeight, my + h);
    const changed: number[] = [];
    if (x1 <= x0 || y1 <= y0) return changed;
    for (let ty = Math.floor(y0 / ts); ty <= Math.floor((y1 - 1) / ts); ty++) {
      for (let tx = Math.floor(x0 / ts); tx <= Math.floor((x1 - 1) / ts); tx++) {
        const key = tileKey(tx, ty);
        let tile = this.tiles.get(key);
        if (!tile && op === 'min') continue; // lowering nothing stays nothing
        const ox = tx * ts;
        const oy = ty * ts;
        const ax = Math.max(x0, ox);
        const bx = Math.min(x1, ox + ts);
        const ay = Math.max(y0, oy);
        const by = Math.min(y1, oy + ts);
        let touched = false;
        let lowered = false;
        // A missing tile reads as zeros until the first change makes it real.
        let cur = tile ?? this.zeros();
        const kind = op === 'set' ? 0 : op === 'max' ? 1 : 2;
        // In bytes: a 4-channel store walks RGBA bytes (ops are byte-wise there).
        const c = this.channels;
        for (let y = ay; y < by; y++) {
          const row = ((y - oy) * ts - ox) * c;
          const srow = ((y - my) * w - mx) * c;
          for (let x = ax * c, xe = bx * c; x < xe; x++) {
            const v = src[srow + x];
            const i = row + x;
            const old = cur[i];
            if (v === old || (kind === 1 && v < old) || (kind === 2 && v > old)) continue;
            if (!touched) {
              // First change on this tile: let an open command snapshot it, then make it real.
              this.beforeWrite?.(key, tile);
              if (!tile) {
                tile = new Uint8Array(this.tileBytes);
                this.tiles.set(key, tile);
              }
              cur = tile;
              touched = true;
            }
            if (v < old) lowered = true;
            cur[i] = v;
          }
        }
        if (!touched) continue;
        if (lowered && isZero(tile!)) this.tiles.delete(key);
        this.markDirty(key);
        changed.push(key);
      }
    }
    return changed;
  }

  private zeroTile: Uint8Array | null = null;
  /** A shared all-zero tile to READ missing tiles from (never written). */
  private zeros(): Uint8Array {
    return (this.zeroTile ??= new Uint8Array(this.tileBytes));
  }

  /** Replace a whole tile (null = remove it) as an EDIT: unlike `putTile` (load / undo), this
   * calls `beforeWrite` first, so an open raster command records it. For results computed off
   * the main thread (a worker returns finished tiles; installing them is O(1) each). */
  replaceTile(key: number, data: Uint8Array | null): void {
    const existing = this.tiles.get(key);
    if (!existing && (data === null || isZero(data))) return;
    this.beforeWrite?.(key, existing);
    if (data === null || isZero(data)) this.deleteTile(key);
    else this.putTile(key, data);
  }

  /** Keys of the tiles a mask-px rectangle overlaps (whether they exist or not), clipped to the canvas. */
  keysInRect(mx: number, my: number, w: number, h: number): number[] {
    const ts = this.tileSize;
    const x0 = Math.max(0, mx);
    const y0 = Math.max(0, my);
    const x1 = Math.min(this.maskWidth, mx + w);
    const y1 = Math.min(this.maskHeight, my + h);
    const out: number[] = [];
    if (x1 <= x0 || y1 <= y0) return out;
    for (let ty = Math.floor(y0 / ts); ty <= Math.floor((y1 - 1) / ts); ty++) for (let tx = Math.floor(x0 / ts); tx <= Math.floor((x1 - 1) / ts); tx++) out.push(tileKey(tx, ty));
    return out;
  }

  /** Order-independent checksum of every tile - proves a rebuild or reload lost nothing. */
  checksum(): number {
    let sum = 0;
    for (const [key, tile] of this.tiles) {
      let h = 2166136261 ^ key;
      for (let i = 0; i < tile.length; i += 7) h = Math.imul(h ^ tile[i], 16777619);
      sum = (sum + (h >>> 0)) >>> 0;
    }
    return sum;
  }
}

/** True when every byte is 0 (word-at-a-time when aligned: a 512² tile is 64k compares). */
export function isZero(a: Uint8Array): boolean {
  if (a.byteOffset % 4 === 0 && a.length % 4 === 0) {
    const w = new Uint32Array(a.buffer, a.byteOffset, a.length / 4);
    for (let i = 0; i < w.length; i++) if (w[i] !== 0) return false;
    return true;
  }
  for (let i = 0; i < a.length; i++) if (a[i] !== 0) return false;
  return true;
}

/** Turns pointer samples into evenly spaced dabs (spacing = a fraction of the radius), carrying
 * the leftover distance between calls so a stroke drawn from many small moves spaces exactly
 * like one drawn from a single long move. */
export class StrokeSampler {
  private last: { x: number; y: number } | null = null;
  private carry = 0;

  radius: number;
  spacing: number;

  constructor(radius: number, spacing = 0.25) {
    this.radius = radius;
    this.spacing = spacing;
  }

  /** Start a stroke; returns the first dab position. */
  begin(x: number, y: number): Array<{ x: number; y: number }> {
    this.last = { x, y };
    this.carry = 0;
    return [{ x, y }];
  }

  move(x: number, y: number): Array<{ x: number; y: number }> {
    if (!this.last) return this.begin(x, y);
    const step = Math.max(0.5, this.radius * this.spacing);
    const dx = x - this.last.x;
    const dy = y - this.last.y;
    const len = Math.hypot(dx, dy);
    const out: Array<{ x: number; y: number }> = [];
    if (len === 0) return out;
    let t = step - this.carry;
    while (t <= len) {
      out.push({ x: this.last.x + (dx * t) / len, y: this.last.y + (dy * t) / len });
      t += step;
    }
    this.carry = len - (t - step);
    this.last = { x, y };
    return out;
  }

  end(): void {
    this.last = null;
    this.carry = 0;
  }
}
