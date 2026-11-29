/** Spatial index over every path, territory and shape (Phase 5): rbush of each item's drawn
 * bounds, kept in step INCREMENTALLY from `Editor.onVector` deltas, like ObjectIndex. Hit tests
 * (click, right-click, path edit), marquee queries and the renderers' visible-set query go
 * through here. Exact tests use the cached geometry (vector/geometry.ts). `VectorIndex.test.ts`. */
import RBush from 'rbush';
import type { PathItem, RegionItem, ShapeItem, VectorCollection, VectorDelta, VectorItem } from '../document/vector';
import type { LabelItem } from '../document/labels';
import type { OverlayItem } from '../document/overlays';
import { pinBounds, pinHitDistance, type PinItem } from '../document/pins';
import type { UnitName } from '../document/types';
import { lightBounds, lightHitDistance, polylineDistance, wallBounds, type DoorItem, type LightItem, type WallItem } from '../document/battle';
import { labelHitDistance, labelLayout } from '../labels/layout';
import { canonicalFamily, onFontsChanged } from '../labels/fonts';
import { overlayContextOf, overlayGeometry, overlayHitDistance, type OverlayContext } from '../overlay/geometry';
import { compareRegionOrder, compareZ } from '../document/vector';
import { itemBounds, pathGeometry, regionGeometry, shapeGeometry, type AABB } from './geometry';
import { pointInPolygon } from './polygon';
import { nearestOnPolyline } from './spline';

export interface IndexedVector extends AABB {
  coll: VectorCollection;
  item: VectorItem;
}

export interface VectorSource {
  doc: {
    paths: readonly PathItem[];
    regions: readonly RegionItem[];
    shapes: readonly ShapeItem[];
    /** Optional so Phase 5-only sources (tests) still attach. */
    labels?: readonly LabelItem[];
    overlays?: readonly OverlayItem[];
    pins?: readonly PinItem[];
    walls?: readonly WallItem[];
    doors?: readonly DoorItem[];
    lights?: readonly LightItem[];
    canvas?: { width: number; height: number; units: { name: UnitName; perPixel: number } };
  };
  onVector(listener: (coll: VectorCollection | null, delta: VectorDelta | null) => void): () => void;
}

export interface VectorHit {
  coll: VectorCollection;
  item: VectorItem;
  /** 0 = inside a fill; otherwise px from the stroke / border. */
  dist: number;
}

const COLLS: VectorCollection[] = ['paths', 'regions', 'shapes', 'labels', 'overlays', 'pins', 'walls', 'doors', 'lights'];

/** Image px per foot from the indexed map's units (battlemaps are in ft; 28 = 140 px / 5 ft). */
export function ctxPxPerFoot(ctx: OverlayContext): number {
  const ftPerUnit = ctx.unit === 'ft' ? 1 : ctx.unit === 'm' ? 3.28084 : 0;
  return ftPerUnit > 0 && ctx.perPixel > 0 ? 1 / (ctx.perPixel * ftPerUnit) : 28;
}

/** Bounds of any vector item (labels from their layout, overlays from their geometry, pins are
 * their tip - the marker is screen-sized, hit tests add it as tolerance). */
export function anyItemBounds(coll: VectorCollection, item: VectorItem, ctx: OverlayContext) {
  if (coll === 'pins') return pinBounds(item as PinItem);
  if (coll === 'walls' || coll === 'doors') return wallBounds(item as WallItem);
  if (coll === 'lights') return lightBounds(item as LightItem, ctxPxPerFoot(ctx));
  if (coll === 'labels') return labelLayout(item as LabelItem).bounds;
  if (coll === 'overlays') return overlayGeometry(item as OverlayItem, ctx).bounds;
  return itemBounds(coll, item);
}

export class VectorIndex {
  private readonly tree = new RBush<IndexedVector>();
  private readonly entries = new Map<string, IndexedVector>();
  private unsub: (() => void) | null = null;
  private unsubFonts: (() => void) | null = null;
  private source: VectorSource | null = null;
  private ctx: OverlayContext = { canvasWidth: 1, canvasHeight: 1, perPixel: 1, unit: 'mi' };
  /** Bumped on every change. */
  version = 0;

  attach(source: VectorSource): void {
    this.detach();
    this.source = source;
    this.rebuild(source.doc);
    this.unsub = source.onVector((coll, delta) => {
      if (coll === null || delta === null) this.rebuild(source.doc);
      else this.apply(coll, delta);
    });
    // Real font metrics replace the stand-in: re-enter that family's labels (their bounds change).
    this.unsubFonts = onFontsChanged((family) => this.refreshLabels(family));
  }

  detach(): void {
    this.unsub?.();
    this.unsub = null;
    this.unsubFonts?.();
    this.unsubFonts = null;
    this.source = null;
  }

  /** Re-enter labels in `family` (all when null) - their layout changed under them. */
  refreshLabels(family: string | null): void {
    const doc = this.source?.doc;
    if (!doc) return;
    const labels = doc.labels ?? [];
    const put = family === null ? labels : labels.filter((l) => canonicalFamily(l.font) === family);
    if (put.length) this.apply('labels', { put: [...put], remove: [] });
  }

  /** Re-enter overlays whose geometry depends on something outside the item (canvas size, units,
   * a trace image's natural size). */
  refreshOverlays(filter?: (o: OverlayItem) => boolean): void {
    const doc = this.source?.doc;
    if (!doc) return;
    if (doc.canvas) this.ctx = overlayContextOf({ canvas: doc.canvas });
    const overlays = doc.overlays ?? [];
    const put = filter ? overlays.filter(filter) : overlays;
    if (put.length) this.apply('overlays', { put: [...put], remove: [] });
  }

  /** The map context overlay geometry was indexed with. */
  get overlayContext(): OverlayContext {
    return this.ctx;
  }

  private key(coll: VectorCollection, id: string): string {
    // The whole name: `paths` and `pins` share a first letter.
    return `${coll}:${id}`;
  }

  private entry(coll: VectorCollection, item: VectorItem): IndexedVector {
    return { ...anyItemBounds(coll, item, this.ctx), coll, item };
  }

  rebuild(doc: VectorSource['doc']): void {
    if (doc.canvas) this.ctx = overlayContextOf({ canvas: doc.canvas });
    this.tree.clear();
    this.entries.clear();
    const all: IndexedVector[] = [];
    for (const coll of COLLS) {
      for (const item of (doc[coll] ?? []) as readonly VectorItem[]) {
        const e = this.entry(coll, item);
        this.entries.set(this.key(coll, item.id), e);
        all.push(e);
      }
    }
    this.tree.load(all);
    this.version++;
  }

  apply(coll: VectorCollection, delta: VectorDelta): void {
    for (const id of delta.remove) this.drop(coll, id);
    for (const item of delta.put) {
      this.drop(coll, item.id);
      const e = this.entry(coll, item);
      this.entries.set(this.key(coll, item.id), e);
      this.tree.insert(e);
    }
    this.version++;
  }

  private drop(coll: VectorCollection, id: string): void {
    const k = this.key(coll, id);
    const e = this.entries.get(k);
    if (!e) return;
    this.tree.remove(e);
    this.entries.delete(k);
  }

  get size(): number {
    return this.entries.size;
  }

  /** Items whose bounds touch the rect. */
  search(rect: AABB, coll?: VectorCollection): IndexedVector[] {
    const found = this.tree.search(rect);
    return coll ? found.filter((e) => e.coll === coll) : found;
  }

  /** Every item under (x, y) within `tol` px, topmost first (territories by sort order, paths and
   * shapes by z; paths above shapes above territories, the render order). `layers` filters. */
  hitTest(x: number, y: number, tol: number, opts: { coll?: VectorCollection; layers?: ReadonlySet<string> } = {}): VectorHit[] {
    const cand = this.tree.search({ minX: x - tol, minY: y - tol, maxX: x + tol, maxY: y + tol });
    const hits: VectorHit[] = [];
    for (const e of cand) {
      if (opts.coll && e.coll !== opts.coll) continue;
      if (opts.layers && !opts.layers.has(e.item.layer)) continue;
      const d = hitDistance(e.coll, e.item, x, y, tol, this.ctx);
      if (d !== null) hits.push({ coll: e.coll, item: e.item, dist: d });
    }
    const rank: Record<VectorCollection, number> = { lights: 8, doors: 7, walls: 6, pins: 5, overlays: 4, labels: 3, paths: 2, shapes: 1, regions: 0 };
    hits.sort((a, b) => {
      if (a.coll !== b.coll) return rank[b.coll] - rank[a.coll];
      if (a.coll === 'regions') return compareRegionOrder(b.item as RegionItem, a.item as RegionItem);
      return compareZ(b.item, a.item);
    });
    return hits;
  }
}

/** Distance of (x, y) from the item as drawn (0 inside a filled shape / territory), or null when
 * further than `tol`. */
export function hitDistance(coll: VectorCollection, item: VectorItem, x: number, y: number, tol: number, ctx?: OverlayContext): number | null {
  if (coll === 'pins') return pinHitDistance(item as PinItem, x, y, tol);
  if (coll === 'walls' || coll === 'doors') return polylineDistance((item as WallItem).points, x, y, tol);
  if (coll === 'lights') return lightHitDistance(item as LightItem, x, y, tol);
  if (coll === 'labels') return labelHitDistance(labelLayout(item as LabelItem), x, y, tol);
  if (coll === 'overlays') return ctx ? overlayHitDistance(item as OverlayItem, ctx, x, y, tol) : null;
  if (coll === 'paths') {
    const p = item as PathItem;
    const g = pathGeometry(p);
    const hit = nearestOnPolyline(g.line, x, y, !!p.closed);
    if (!hit) return null;
    const d = Math.max(0, hit.dist - p.width / 2);
    return d <= tol ? d : null;
  }
  const g = coll === 'regions' ? regionGeometry(item as RegionItem) : shapeGeometry(item as ShapeItem);
  if (pointInPolygon(g.outline, x, y)) return 0;
  const edge = nearestOnPolyline(g.outline, x, y, true);
  if (!edge) return null;
  const half = coll === 'regions' ? (item as RegionItem).borderWidth / 2 : ((item as ShapeItem).border?.width ?? 0) / 2;
  const d = Math.max(0, edge.dist - half);
  return d <= tol ? d : null;
}
