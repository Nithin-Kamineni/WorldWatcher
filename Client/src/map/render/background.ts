/** The floor's background image for the Pixi play map (parity X1, charter S7).
 *
 * With a pyramid (512² WebP mips from the backend), it draws the coarsest level - one small
 * tile - straight away, then streams just the tiles of the level that matches the current zoom
 * over the visible area; anything not loaded yet shows the coarse level through. Tiles are
 * decoded off the main thread (createImageBitmap) and kept in an LRU of `TILE_CACHE` tiles.
 * Without a pyramid it draws the full image (downscaled to the GPU's limit if need be).
 *
 * Everything sits in the floor group in LOCAL stage px, placed by the background fit, so it
 * rotates and flips with the tokens (CLAUDE.md "Map coordinates"). */
import { Container, Sprite, Texture } from 'pixi.js';
import { assetPyramidTileUrl } from '../../api/client';
import { stagePointToImage, type BackgroundFit } from '../../utils/mapFit';
import { screenToVisual, toLocalPoint, type FloorTransform, type StageView } from '../../utils/mapCanvasMath';

export type BackgroundSource =
  | { kind: 'pyramid'; assetId: string; width: number; height: number; levels: number; tileSize: number }
  | { kind: 'image'; bitmap: ImageBitmap | HTMLCanvasElement; width: number; height: number };

const TILE_CACHE = 192;
const MAX_IN_FLIGHT = 6;

interface TileEntry {
  key: string;
  level: number;
  tx: number;
  ty: number;
  sprite: Sprite | null;
  loading: boolean;
  failed: boolean;
  lastUsed: number;
}

/** Pick the pyramid level whose texels are at least as dense as the screen's pixels. Pure. */
export function pyramidLevelFor(screenPxPerImagePx: number, levels: number): number {
  if (!(screenPxPerImagePx > 0)) return levels - 1;
  const l = Math.floor(Math.log2(1 / screenPxPerImagePx));
  return Math.max(0, Math.min(levels - 1, l));
}

/** Tiles of `level` intersecting an image-px rect (expanded by one tile). Pure. */
export function tilesInRect(
  rect: { minX: number; minY: number; maxX: number; maxY: number },
  level: number,
  imageW: number,
  imageH: number,
  tileSize: number,
): Array<[number, number]> {
  const span = tileSize * 2 ** level;
  const cols = Math.ceil(Math.ceil(imageW / 2 ** level) / tileSize);
  const rows = Math.ceil(Math.ceil(imageH / 2 ** level) / tileSize);
  const x0 = Math.max(0, Math.floor(rect.minX / span) - 1);
  const y0 = Math.max(0, Math.floor(rect.minY / span) - 1);
  const x1 = Math.min(cols - 1, Math.floor(rect.maxX / span) + 1);
  const y1 = Math.min(rows - 1, Math.floor(rect.maxY / span) + 1);
  const out: Array<[number, number]> = [];
  for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) out.push([tx, ty]);
  return out;
}

export class BackgroundLayer {
  readonly root = new Container();
  private source: BackgroundSource | null = null;
  private fit: BackgroundFit | null = null;
  private base: Container = new Container();
  private detail: Container = new Container();
  private single: Sprite | null = null;
  private tiles = new Map<string, TileEntry>();
  private inFlight = 0;
  private queue: TileEntry[] = [];
  private clock = 0;
  private currentLevel = -1;
  /** Called when a tile lands, so the view draws a frame. */
  onChange: () => void = () => {};
  /** Bytes of tile textures resident (for the Memory Governor). */
  gpuBytes = 0;

  /** Real pixels are on screen: the full image, or the coarsest pyramid tile. */
  get ready(): boolean {
    if (this.single) return true;
    const src = this.source;
    return !!src && src.kind === 'pyramid' && !!this.tiles.get(`${src.levels - 1}/0_0`)?.sprite;
  }

  constructor() {
    this.root.eventMode = 'none';
    this.root.addChild(this.base, this.detail);
  }

  setSource(source: BackgroundSource | null, fit: BackgroundFit | null): void {
    if (source === this.source && fit === this.fit) return;
    const sourceChanged = source !== this.source;
    this.source = source;
    this.fit = fit;
    if (sourceChanged) this.clear();
    if (!source || !fit) return;
    if (source.kind === 'image') {
      if (!this.single) {
        // skipCache: Pixi's cache would hand a rebuilt scene the texture the old Application destroyed (X3).
        this.single = new Sprite(Texture.from(source.bitmap, true));
        this.base.addChild(this.single);
        this.gpuBytes = source.bitmap.width * source.bitmap.height * 4;
      }
      this.single.position.set(fit.x, fit.y);
      this.single.width = source.width * fit.scale;
      this.single.height = source.height * fit.scale;
      return;
    }
    // Pyramid: the coarsest level is one tile - fetch it first (low-res first, S7).
    for (const t of this.tiles.values()) if (t.sprite) this.place(t);
    this.request(source.levels - 1, 0, 0, true);
  }

  /** Called when the camera, viewport or floor transform changed. Picks the level for the zoom
   * and requests the visible tiles of it. */
  update(view: StageView, viewport: { width: number; height: number }, t: FloorTransform): void {
    const src = this.source;
    const fit = this.fit;
    if (!src || src.kind !== 'pyramid' || !fit) return;
    const level = pyramidLevelFor(view.scale * fit.scale, src.levels);
    // The visible area in image px: the four viewport corners through screen -> visual -> local -> image.
    const corners = [
      { x: 0, y: 0 },
      { x: viewport.width, y: 0 },
      { x: 0, y: viewport.height },
      { x: viewport.width, y: viewport.height },
    ].map((c) => {
      const local = toLocalPoint(screenToVisual(c, view), t);
      return stagePointToImage(local.x, local.y, fit);
    });
    const rect = {
      minX: Math.min(...corners.map((c) => c.x)),
      minY: Math.min(...corners.map((c) => c.y)),
      maxX: Math.max(...corners.map((c) => c.x)),
      maxY: Math.max(...corners.map((c) => c.y)),
    };
    this.showLevel(level, rect);
  }

  /** Plan 12 S9 (the Atlas's stacked pyramids): the caller already knows the visible rect in IMAGE
   * px and the screen px per image px - a child map placed under an anisotropic, re-rooted camera
   * has no single StageView to pass to `update`. */
  updateRegion(screenPxPerImagePx: number, rect: { minX: number; minY: number; maxX: number; maxY: number }): void {
    const src = this.source;
    if (!src || src.kind !== 'pyramid' || !this.fit) return;
    this.showLevel(pyramidLevelFor(screenPxPerImagePx, src.levels), rect);
  }

  private showLevel(level: number, rect: { minX: number; minY: number; maxX: number; maxY: number }): void {
    const src = this.source;
    if (!src || src.kind !== 'pyramid') return;
    this.currentLevel = level;
    if (level !== src.levels - 1) for (const [tx, ty] of tilesInRect(rect, level, src.width, src.height, src.tileSize)) this.request(level, tx, ty, false);
    // Only the current level shows over the base; others stay cached for a quick zoom back.
    for (const t of this.tiles.values()) if (t.sprite && t.level !== src.levels - 1) t.sprite.visible = t.level === level;
  }

  private request(level: number, tx: number, ty: number, isBase: boolean): void {
    const key = `${level}/${tx}_${ty}`;
    let e = this.tiles.get(key);
    if (!e) {
      e = { key, level, tx, ty, sprite: null, loading: false, failed: false, lastUsed: 0 };
      this.tiles.set(key, e);
    }
    e.lastUsed = ++this.clock;
    if (e.sprite || e.loading || e.failed) return;
    e.loading = true;
    if (isBase) this.queue.unshift(e);
    else this.queue.push(e);
    this.pump();
  }

  private pump(): void {
    const src = this.source;
    if (!src || src.kind !== 'pyramid') return;
    while (this.inFlight < MAX_IN_FLIGHT && this.queue.length) {
      // Most recently wanted first: a fast pan should load where you are, not where you were.
      this.queue.sort((a, b) => (a.level === src.levels - 1 ? -1 : b.level === src.levels - 1 ? 1 : b.lastUsed - a.lastUsed));
      const e = this.queue.shift()!;
      if (e.level !== this.currentLevel && e.level !== src.levels - 1) {
        e.loading = false; // no longer wanted
        continue;
      }
      this.inFlight++;
      const assetId = src.assetId;
      // no-cache = revalidate (a 304, no body): a tile cached by one tab came back CORS-blocked
      // in a second tab of the same browser (the DM page, then the player view) - measured.
      fetch(assetPyramidTileUrl(assetId, e.level, e.tx, e.ty), { cache: 'no-cache' })
        .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
        .then((b) => createImageBitmap(b))
        .then((bmp) => {
          // root destroyed: a tile that lands after a context-loss rebuild threw this layer away
          // with its Application - adding to it threw inside Pixi (EDPa X3).
          if (this.source !== src || this.root.destroyed) {
            bmp.close();
            return;
          }
          e.sprite = new Sprite(Texture.from(bmp));
          this.gpuBytes += bmp.width * bmp.height * 4;
          (e.level === src.levels - 1 ? this.base : this.detail).addChild(e.sprite);
          this.place(e);
          e.sprite.visible = e.level === src.levels - 1 || e.level === this.currentLevel;
          this.evict();
          this.onChange();
        })
        .catch(() => {
          e.failed = true;
        })
        .finally(() => {
          e.loading = false;
          this.inFlight--;
          this.pump();
        });
    }
  }

  private place(e: TileEntry): void {
    const src = this.source;
    const fit = this.fit;
    if (!e.sprite || !src || src.kind !== 'pyramid' || !fit) return;
    const f = 2 ** e.level;
    const span = src.tileSize * f;
    e.sprite.position.set(fit.x + e.tx * span * fit.scale, fit.y + e.ty * span * fit.scale);
    // Real tile size (edge tiles are smaller), plus a hair of overlap so bilinear seams vanish.
    e.sprite.width = e.sprite.texture.width * f * fit.scale + (e.level === src.levels - 1 ? 0 : 0.5);
    e.sprite.height = e.sprite.texture.height * f * fit.scale + (e.level === src.levels - 1 ? 0 : 0.5);
  }

  private evict(): void {
    const src = this.source;
    if (!src || src.kind !== 'pyramid') return;
    const loaded = [...this.tiles.values()].filter((t) => t.sprite && t.level !== src.levels - 1);
    if (loaded.length <= TILE_CACHE) return;
    loaded.sort((a, b) => a.lastUsed - b.lastUsed);
    for (const t of loaded.slice(0, loaded.length - TILE_CACHE)) {
      if (t.level === this.currentLevel && t.lastUsed > this.clock - 64) continue; // on screen right now
      this.gpuBytes -= t.sprite!.texture.width * t.sprite!.texture.height * 4;
      t.sprite!.destroy({ texture: true, textureSource: true });
      this.tiles.delete(t.key);
    }
  }

  /** Graphics restarted: keep the source, drop every GPU object; they reload on demand. */
  private clear(): void {
    this.queue = [];
    for (const t of this.tiles.values()) t.sprite?.destroy({ texture: true, textureSource: true });
    this.tiles.clear();
    this.single?.destroy({ texture: true, textureSource: false });
    this.single = null;
    this.base.removeChildren();
    this.detail.removeChildren();
    this.gpuBytes = 0;
    this.currentLevel = -1;
  }

  destroy(): void {
    this.clear();
    this.source = null;
    this.root.destroy({ children: true });
  }
}
