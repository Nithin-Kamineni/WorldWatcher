/** Which parts of the globe texture are out of date (Plan/10 §4.5, GLB5). Pure bookkeeping, no
 * Pixi: the globe view (editor/render/GlobeView.ts) marks image-px rects dirty as edits land and
 * takes a few texture tiles per frame, nearest the view first.
 *
 * The texture is the whole map at `scale` (texture px per image px), cut into `tile`-px squares.
 * With `wrapX` (Plan/10 GLB7, the globe view sets it - a globe map wraps left-right) a rect that
 * reaches past x = 0 or x = W also dirties its copy one period over, since the texture draws what
 * crosses the seam on both sides (core/globe/seamWrap.ts). */

export interface DirtyRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TextureTile {
  key: number;
  /** Texture px. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export const GLOBE_TILE_PX = 1024;

export class GlobeDirtyTiles {
  readonly texWidth: number;
  readonly texHeight: number;
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly tile: number;
  readonly cols: number;
  readonly rows: number;
  /** Texture px per image px. */
  readonly scale: number;
  private readonly dirty = new Set<number>();
  /** Everything needs drawing (a fresh texture, a theme change). */
  full = true;
  /** GLB7: the image wraps left-right (a rect past an edge dirties the other side too). */
  wrapX = false;

  constructor(texWidth: number, texHeight: number, imageWidth: number, imageHeight: number, tile = GLOBE_TILE_PX) {
    this.texWidth = Math.max(1, Math.round(texWidth));
    this.texHeight = Math.max(1, Math.round(texHeight));
    this.imageWidth = Math.max(1, imageWidth);
    this.imageHeight = Math.max(1, imageHeight);
    this.tile = Math.max(16, tile);
    this.cols = Math.ceil(this.texWidth / this.tile);
    this.rows = Math.ceil(this.texHeight / this.tile);
    this.scale = this.texWidth / this.imageWidth;
  }

  get size(): number {
    return this.full ? this.cols * this.rows : this.dirty.size;
  }

  get pending(): boolean {
    return this.full || this.dirty.size > 0;
  }

  markAll(): void {
    this.full = true;
    this.dirty.clear();
  }

  /** Mark an image-px rect (grown by `pad` image px) dirty. Returns the number of tiles touched. */
  markImageRect(r: DirtyRect, pad = 0): number {
    if (this.full) return 0;
    if (!(r.width >= 0 && r.height >= 0) || !Number.isFinite(r.x + r.y + r.width + r.height)) {
      this.markAll();
      return 0;
    }
    let n = this.markOne(r, pad);
    if (this.wrapX) {
      const W = this.imageWidth;
      if (r.x - pad < 0) n += this.markOne({ ...r, x: r.x + W }, pad);
      if (r.x + r.width + pad > W) n += this.markOne({ ...r, x: r.x - W }, pad);
    }
    return n;
  }

  private markOne(r: DirtyRect, pad: number): number {
    const s = this.scale;
    const x0 = Math.max(0, Math.floor(((r.x - pad) * s) / this.tile));
    const y0 = Math.max(0, Math.floor(((r.y - pad) * s) / this.tile));
    const x1 = Math.min(this.cols - 1, Math.floor(((r.x + r.width + pad) * s) / this.tile));
    const y1 = Math.min(this.rows - 1, Math.floor(((r.y + r.height + pad) * s) / this.tile));
    let n = 0;
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        this.dirty.add(ty * this.cols + tx);
        n++;
      }
    }
    return n;
  }

  tileRect(key: number): TextureTile {
    const tx = key % this.cols;
    const ty = Math.floor(key / this.cols);
    const x = tx * this.tile;
    const y = ty * this.tile;
    return { key, x, y, width: Math.min(this.tile, this.texWidth - x), height: Math.min(this.tile, this.texHeight - y) };
  }

  /** The tile's centre in image px. */
  tileCentreImage(key: number): { x: number; y: number } {
    const t = this.tileRect(key);
    return { x: (t.x + t.width / 2) / this.scale, y: (t.y + t.height / 2) / this.scale };
  }

  /** Dirty tiles, best first by `priority` (higher first; e.g. facing the viewer). Does NOT clear
   * them - call `done(key)` for each one drawn. */
  ordered(priority: (key: number) => number): number[] {
    const keys = [...this.dirty];
    const p = new Map(keys.map((k) => [k, priority(k)] as const));
    keys.sort((a, b) => p.get(b)! - p.get(a)! || a - b);
    return keys;
  }

  done(key: number): void {
    this.dirty.delete(key);
  }

  /** The next redraw: the best dirty tile by `priority`, grown to the `maxCols` x `maxRows` window
   * around it that holds the most dirty tiles, trimmed to their bounding box (texture px). A world
   * render costs ~1 ms of CPU whatever its target's size (PERF-GLOBE-PAINT), and a brush stroke
   * dirties neighbouring tiles together, so one render into their union replaces two to four.
   * Clean tiles inside the box are simply redrawn. Does NOT clear anything - `done` each of `keys`.
   * Never merges across the texture's right edge (the wrap is the shader's job). */
  nextBatch(priority: (key: number) => number, maxCols = 2, maxRows = 2): (TextureTile & { keys: number[] }) | null {
    if (!this.dirty.size) return null;
    let best = -1;
    let bestP = -Infinity;
    for (const k of this.dirty) {
      const p = priority(k);
      if (p > bestP || (p === bestP && k < best)) {
        best = k;
        bestP = p;
      }
    }
    const bx = best % this.cols;
    const by = Math.floor(best / this.cols);
    let win: { c0: number; r0: number; n: number } | null = null;
    for (let dr = 0; dr < maxRows; dr++) {
      for (let dc = 0; dc < maxCols; dc++) {
        const c0 = bx - dc;
        const r0 = by - dr;
        if (c0 < 0 || r0 < 0) continue; // a window past the far edge is clipped by the loops below
        let n = 0;
        for (let r = r0; r < Math.min(this.rows, r0 + maxRows); r++) for (let c = c0; c < Math.min(this.cols, c0 + maxCols); c++) if (this.dirty.has(r * this.cols + c)) n++;
        if (!win || n > win.n) win = { c0, r0, n };
      }
    }
    const w = win ?? { c0: bx, r0: by, n: 1 };
    let cMin = bx, cMax = bx, rMin = by, rMax = by;
    const keys: number[] = [];
    for (let r = w.r0; r < Math.min(this.rows, w.r0 + maxRows); r++) {
      for (let c = w.c0; c < Math.min(this.cols, w.c0 + maxCols); c++) {
        const k = r * this.cols + c;
        if (!this.dirty.has(k)) continue;
        keys.push(k);
        cMin = Math.min(cMin, c);
        cMax = Math.max(cMax, c);
        rMin = Math.min(rMin, r);
        rMax = Math.max(rMax, r);
      }
    }
    const a = this.tileRect(rMin * this.cols + cMin);
    const b = this.tileRect(rMax * this.cols + cMax);
    return { key: best, x: a.x, y: a.y, width: b.x + b.width - a.x, height: b.y + b.height - a.y, keys };
  }

  /** The full redraw ran. */
  doneAll(): void {
    this.full = false;
    this.dirty.clear();
  }
}

/** Union of two rects (either may be null). */
export function unionRect(a: DirtyRect | null, b: DirtyRect | null): DirtyRect | null {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

/** The globe texture's size for a map: its width, capped by the profile / Governor / GPU limit,
 * and the map's own width (no upscaling), height in proportion. */
export function globeTextureSize(imageWidth: number, imageHeight: number, cap: number, maxTexture: number): { width: number; height: number } {
  const w = Math.max(64, Math.min(cap, maxTexture, Math.round(imageWidth)));
  const h = Math.max(32, Math.min(maxTexture, Math.round((w * imageHeight) / Math.max(1, imageWidth))));
  return { width: w, height: h };
}

/** Texture width cap: 8192 on a high profile (the RTX), 4096 otherwise (Plan/10 §2); the Memory
 * Governor's step 1 drops it to 4096, step 3 to 2048. (Step 2 is "while interacting" and comes and
 * goes with every drag: GlobeView ignores it rather than reallocating - this function would say
 * 4096.) */
export function globeTextureCap(highProfile: boolean, governorStep: number): number {
  const base = highProfile ? 8192 : 4096;
  if (governorStep >= 3) return Math.min(base, 2048);
  if (governorStep >= 1) return Math.min(base, 4096);
  return base;
}

/** Bytes of an RGBA8 texture with a full mip chain. */
export function mippedRgbaBytes(width: number, height: number): number {
  return Math.round(width * height * 4 * (4 / 3));
}
