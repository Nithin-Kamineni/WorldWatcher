/** Trace images (Phase 6, Plan/03 §8, WD trace tool): reference pictures to trace over, drawn in
 * `overlaySlots.traceUnder` (above the map, under the grid, labels and overlays) or, with `above`,
 * `traceOver` (over everything). Opacity, rotation, scale and blend per item; overlay blend is
 * Pixi's advanced mode (WebGL reads the back buffer, see blendModes.ts). NEVER exported:
 * EditorScene.renderRegion hides both slots.
 *
 * The decoded image is a CPU ImageBitmap kept for the page's life, so a context loss rebuilds
 * the textures without refetching (nothing lives only on the GPU). Once an image loads, its
 * natural size goes to overlay/geometry `setTraceSize` and the index re-enters the traces that
 * use it (hit tests then match the picture). Updates follow `onVector` deltas on the overlays
 * collection; idle frames are one boolean and one identity compare. */
import { Container, ImageSource, Sprite, Texture } from 'pixi.js';
import { assetFileUrl } from '../../api/client';
import type { Editor } from '../core/Editor';
import { findLayer } from '../core/document/createDocument';
import type { MapProjectDoc } from '../core/document/types';
import type { OverlayItem, TraceItem } from '../core/document/overlays';
import { setTraceSize } from '../core/overlay/geometry';
import { pixiBlendMode } from './blendModes';

/** Longest side uploaded to the GPU; bigger pictures are downscaled once on decode (the sprite
 * scales back up, so the trace keeps its size on the map). */
const MAX_TEXTURE_SIDE = 8192;

interface Loaded {
  bitmap: ImageBitmap;
  /** Natural (source) size: TraceItem.scale is image px per SOURCE px. */
  w: number;
  h: number;
}

/** Decoded images per asset, shared by every scene on the page (a reopened map doesn't refetch). */
const bitmaps = new Map<string, Promise<Loaded | null>>();

/** Fetch and decode a trace picture (downscaled to MAX_TEXTURE_SIDE). Null on failure. */
export function loadTraceBitmap(assetId: string): Promise<Loaded | null> {
  let p = bitmaps.get(assetId);
  if (!p) {
    p = (async () => {
      try {
        const res = await fetch(assetFileUrl(assetId));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const full = await createImageBitmap(blob);
        const w = full.width;
        const h = full.height;
        const k = Math.min(1, MAX_TEXTURE_SIDE / Math.max(w, h));
        if (k >= 1) return { bitmap: full, w, h };
        full.close();
        const bitmap = await createImageBitmap(blob, { resizeWidth: Math.max(1, Math.round(w * k)), resizeHeight: Math.max(1, Math.round(h * k)), resizeQuality: 'high' });
        return { bitmap, w, h };
      } catch (e) {
        console.warn(`[trace] could not load trace image ${assetId}:`, e);
        bitmaps.delete(assetId); // let a later attempt retry
        return null;
      }
    })();
    bitmaps.set(assetId, p);
  }
  return p;
}

export class TraceRenderer {
  private readonly editor: Editor;
  private readonly unsub: () => void;
  readonly under = new Container({ label: 'trace-images-under' });
  readonly over = new Container({ label: 'trace-images-over' });
  private built = false;
  private dirty = true;
  private lastGroups: MapProjectDoc['groups'] | null = null;
  private readonly sprites = new Map<string, { sprite: Sprite; item: TraceItem | null; assetId: string }>();
  private readonly textures = new Map<string, Texture>();
  private readonly loaded = new Map<string, Loaded>();
  private readonly pending = new Map<string, Promise<unknown>>();

  constructor(editor: Editor) {
    this.editor = editor;
    this.unsub = editor.onVector((coll) => {
      if (coll === null || coll === 'overlays') this.dirty = true;
    });
  }

  build(underSlot: Container, overSlot: Container): void {
    underSlot.addChild(this.under);
    overSlot.addChild(this.over);
    this.built = true;
    this.dirty = true;
    this.update();
  }

  teardown(): void {
    for (const s of this.sprites.values()) s.sprite.destroy();
    this.sprites.clear();
    for (const t of this.textures.values()) t.destroy(false);
    this.textures.clear();
    this.under.removeFromParent();
    this.over.removeFromParent();
    this.built = false;
  }

  dispose(): void {
    this.unsub();
  }

  /** Resolves once every trace image the document uses has loaded (or failed) and is drawn. */
  async settled(): Promise<void> {
    for (let i = 0; i < 10; i++) {
      this.update();
      const waits = [...this.pending.values()];
      if (!waits.length) return;
      await Promise.all(waits);
    }
  }

  /** Per frame. */
  update(): void {
    if (!this.built) return;
    const doc = this.editor.doc;
    if (!this.dirty && doc.groups === this.lastGroups) return;
    this.dirty = false;
    this.lastGroups = doc.groups;
    const items = (doc.overlays as readonly OverlayItem[]).filter((o): o is TraceItem => o.kind === 'trace');
    const seen = new Set<string>();
    let reorder = false;
    for (const it of items) {
      seen.add(it.id);
      let rec = this.sprites.get(it.id);
      if (!rec || rec.assetId !== it.assetId) {
        rec?.sprite.destroy();
        rec = { sprite: new Sprite(Texture.EMPTY), item: null, assetId: it.assetId };
        rec.sprite.anchor.set(0.5);
        this.sprites.set(it.id, rec);
        reorder = true;
      }
      const tex = this.texture(it.assetId);
      if (tex && rec.sprite.texture !== tex) {
        rec.sprite.texture = tex;
        rec.item = null; // re-apply the scale for the real size
      }
      const visible = findLayer(doc, it.layer)?.visible !== false && !!tex;
      if (rec.sprite.visible !== visible) rec.sprite.visible = visible;
      if (rec.item === it) continue;
      if (!rec.item || rec.item.above !== it.above || rec.item.z !== it.z) reorder = true;
      rec.item = it;
      this.apply(rec.sprite, it);
    }
    for (const [id, rec] of this.sprites) {
      if (seen.has(id)) continue;
      rec.sprite.destroy();
      this.sprites.delete(id);
    }
    if (reorder) this.order();
  }

  private apply(s: Sprite, it: TraceItem): void {
    const l = this.loaded.get(it.assetId);
    s.position.set(it.cx, it.cy);
    s.rotation = it.rot ?? 0;
    // Item scale is per SOURCE px; the texture may have been downscaled on decode.
    const k = l ? (it.scale * l.w) / l.bitmap.width : it.scale;
    s.scale.set(k);
    s.alpha = it.opacity ?? 0.5;
    s.blendMode = pixiBlendMode(it.blend);
  }

  private order(): void {
    const recs = [...this.sprites.entries()]
      .filter(([, r]) => r.item)
      .sort(([a, ra], [b, rb]) => (ra.item!.z ?? 0) - (rb.item!.z ?? 0) || (a < b ? -1 : a > b ? 1 : 0));
    for (const [, r] of recs) (r.item!.above ? this.over : this.under).addChild(r.sprite); // re-adding moves it to the end
  }

  /** The texture for an asset, or null while it loads (starting the load). */
  private texture(assetId: string): Texture | null {
    const have = this.textures.get(assetId);
    if (have) return have;
    const l = this.loaded.get(assetId);
    if (l) {
      const t = new Texture({ source: new ImageSource({ resource: l.bitmap, scaleMode: 'linear', autoGenerateMipmaps: true }) });
      this.textures.set(assetId, t);
      return t;
    }
    if (!this.pending.has(assetId)) {
      const p = loadTraceBitmap(assetId).then((r) => {
        this.pending.delete(assetId);
        if (!r) return;
        this.loaded.set(assetId, r);
        if (setTraceSize(assetId, r.w, r.h)) this.editor.vectorIndex.refreshOverlays((o) => o.kind === 'trace' && o.assetId === assetId);
        this.dirty = true;
      });
      this.pending.set(assetId, p);
    }
    return null;
  }
}
