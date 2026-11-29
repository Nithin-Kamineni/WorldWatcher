/** Spatial index over every path, territory and shape (Phase 5): rbush of each item's drawn
 * bounds, kept in step INCREMENTALLY from `Editor.onVector` deltas, like ObjectIndex. Hit tests
 * (click, right-click, path edit), marquee queries and the renderers' visible-set query go
 * through here. Exact tests use the cached geometry (vector/geometry.ts). `VectorIndex.test.ts`. */
import RBush from 'rbush';
import type { PathItem, RegionItem, ShapeItem, VectorCollection, VectorDelta, VectorItem } from '../document/vector';
import { compareRegionOrder, compareZ } from '../document/vector';
import { itemBounds, pathGeometry, regionGeometry, shapeGeometry, type AABB } from './geometry';
import { pointInPolygon } from './polygon';
import { nearestOnPolyline } from './spline';

export interface IndexedVector extends AABB {
  coll: VectorCollection;
  item: VectorItem;
}

export interface VectorSource {
  doc: { paths: readonly PathItem[]; regions: readonly RegionItem[]; shapes: readonly ShapeItem[] };
  onVector(listener: (coll: VectorCollection | null, delta: VectorDelta | null) => void): () => void;
}

export interface VectorHit {
  coll: VectorCollection;
  item: VectorItem;
  /** 0 = inside a fill; otherwise px from the stroke / border. */
  dist: number;
}

const COLLS: VectorCollection[] = ['paths', 'regions', 'shapes'];

export class VectorIndex {
  private readonly tree = new RBush<IndexedVector>();
  private readonly entries = new Map<string, IndexedVector>();
  private unsub: (() => void) | null = null;
  /** Bumped on every change. */
  version = 0;

  attach(source: VectorSource): void {
    this.detach();
    this.rebuild(source.doc);
    this.unsub = source.onVector((coll, delta) => {
      if (coll === null || delta === null) this.rebuild(source.doc);
      else this.apply(coll, delta);
    });
  }

  detach(): void {
    this.unsub?.();
    this.unsub = null;
  }

  private key(coll: VectorCollection, id: string): string {
    return `${coll[0]}:${id}`;
  }

  private entry(coll: VectorCollection, item: VectorItem): IndexedVector {
    return { ...itemBounds(coll, item), coll, item };
  }

  rebuild(doc: VectorSource['doc']): void {
    this.tree.clear();
    this.entries.clear();
    const all: IndexedVector[] = [];
    for (const coll of COLLS) {
      for (const item of doc[coll] as readonly VectorItem[]) {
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
      const d = hitDistance(e.coll, e.item, x, y, tol);
      if (d !== null) hits.push({ coll: e.coll, item: e.item, dist: d });
    }
    const rank: Record<VectorCollection, number> = { paths: 2, shapes: 1, regions: 0 };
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
export function hitDistance(coll: VectorCollection, item: VectorItem, x: number, y: number, tol: number): number | null {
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
