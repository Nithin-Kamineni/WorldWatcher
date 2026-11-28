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
}

export const DEFAULT_MASK_OPTIONS: MaskTilesOptions = { worldSize: 8192, scale: 0.5, tileSize: 512 };

export type DabMode = 'add' | 'erase';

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
}

export const tileKey = (tx: number, ty: number): number => ty * 65536 + tx;
export const tileCoords = (key: number): [number, number] => [key % 65536, Math.floor(key / 65536)];

/** Built-in dirty channels: the renderer, the distance-field worker, and autosave. Each drains
 * at its own pace, so one consumer never steals another's notifications. */
export type DirtyChannel = 'render' | 'field' | 'save';
const CHANNELS: DirtyChannel[] = ['render', 'field', 'save'];

export class SparseMaskTiles {
  /** The longer side, in world px. */
  readonly worldSize: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly tileSize: number;
  /** Tiles across and down. */
  readonly tilesX: number;
  readonly tilesY: number;
  /** max(tilesX, tilesY) - kept for square-world callers (the Phase 0 spike). */
  readonly tilesPerSide: number;
  /** World px covered by one tile. */
  readonly tileWorldSize: number;
  private readonly tiles = new Map<number, Uint8Array>();
  private readonly dirty: Record<DirtyChannel, Set<number>> = { render: new Set(), field: new Set(), save: new Set() };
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
    return this.tiles.size * this.tileSize * this.tileSize;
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
    if (data.length !== this.tileSize * this.tileSize) throw new Error(`tile must be ${this.tileSize}² bytes`);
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
    const hard = Math.min(0.999, Math.max(0, dab.hardness));
    const strength = Math.min(1, Math.max(0, dab.strength));
    const solid = r * hard;
    const fall = Math.max(1e-6, r - solid);
    const changed: number[] = [];

    for (let ty = Math.floor(y0 / ts); ty <= Math.floor(y1 / ts); ty++) {
      for (let tx = Math.floor(x0 / ts); tx <= Math.floor(x1 / ts); tx++) {
        const key = tileKey(tx, ty);
        let tile = this.tiles.get(key);
        if (!tile && dab.mode === 'erase') continue;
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
            const d = Math.sqrt(dx * dx + dy * dy);
            if (d >= r) continue;
            let a = d <= solid ? 1 : 1 - (d - solid) / fall;
            a = a * a * (3 - 2 * a) * strength; // smoothstep falloff
            const i = row + lx;
            const old = tile[i];
            const next = dab.mode === 'add' ? Math.max(old, Math.round(a * 255)) : Math.min(old, Math.round((1 - a) * 255));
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

  /** Read one mask value at a world point (0..255). Empty space reads 0. */
  sample(wx: number, wy: number): number {
    const mx = Math.floor(wx * this.scale);
    const my = Math.floor(wy * this.scale);
    if (mx < 0 || my < 0) return 0;
    const tile = this.tiles.get(tileKey(Math.floor(mx / this.tileSize), Math.floor(my / this.tileSize)));
    if (!tile) return 0;
    return tile[(my % this.tileSize) * this.tileSize + (mx % this.tileSize)];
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
