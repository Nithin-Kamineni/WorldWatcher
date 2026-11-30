/** Spatial index over every stamps layer's objects (Phase 4): rbush of each object's image-px
 * AABB, kept in step INCREMENTALLY from `Editor.onObjects` deltas (no per-frame diffing of a 50k
 * array). Hit tests, marquee/lasso selection, the object eraser, scatter spacing against existing
 * objects and the renderer's visible-set query all go through here.
 *
 * Plain TS; `ObjectIndex.test.ts`. Asset sizes come from the catalogue; when an asset's metadata
 * arrives later (`catalog.subscribe`) call `refreshAsset` / `rebuild`, since its box changes. */
import RBush from 'rbush';
import type { AssetCatalog } from '../assets/types';
import type { ObjectDelta, PlacedObject } from '../document/objects';
import { objectAABB, objectContains, type AABB } from './geometry';

export interface IndexedObject extends AABB {
  layerId: string;
  obj: PlacedObject;
}

/** Deltas this big go through rbush's bulk load (`apply`). */
const BULK_MIN = 64;
/** ...and rebuild the whole layer's tree when they touch this share of it. */
const REBUILD_SHARE = 0.5;

interface ObjectSource {
  doc: { objects: Record<string, readonly PlacedObject[]> };
  onObjects(listener: (layerId: string | null, delta: ObjectDelta | null) => void): () => void;
}

export class ObjectIndex {
  private readonly trees = new Map<string, RBush<IndexedObject>>();
  private readonly entries = new Map<string, Map<string, IndexedObject>>();
  private catalog: AssetCatalog;
  private unsub: (() => void) | null = null;
  /** Bumped on every change - renderers / selection can cheaply tell "anything moved?". */
  version = 0;

  constructor(catalog: AssetCatalog) {
    this.catalog = catalog;
  }

  /** Index the editor's current objects and follow its deltas. */
  attach(editor: ObjectSource): void {
    this.detach();
    this.rebuild(editor.doc.objects);
    this.unsub = editor.onObjects((layerId, delta) => {
      if (layerId === null || delta === null) this.rebuild(editor.doc.objects);
      else this.apply(layerId, delta);
    });
  }

  detach(): void {
    this.unsub?.();
    this.unsub = null;
  }

  setCatalog(catalog: AssetCatalog): void {
    this.catalog = catalog;
  }

  rebuild(objects: Record<string, readonly PlacedObject[]>): void {
    this.trees.clear();
    this.entries.clear();
    for (const [layerId, list] of Object.entries(objects)) {
      const items = list.map((o) => this.entry(layerId, o));
      const map = new Map<string, IndexedObject>();
      for (const e of items) map.set(e.obj.id, e);
      this.entries.set(layerId, map);
      this.trees.set(layerId, new RBush<IndexedObject>().load(items));
    }
    this.version++;
  }

  apply(layerId: string, delta: ObjectDelta): void {
    let map = this.entries.get(layerId);
    let tree = this.trees.get(layerId);
    if (!map || !tree) {
      map = new Map();
      tree = new RBush<IndexedObject>();
      this.entries.set(layerId, map);
      this.trees.set(layerId, tree);
    }
    const n = delta.put.length + delta.remove.length;
    if (n < BULK_MIN) {
      for (const o of delta.put) {
        const old = map.get(o.id);
        if (old) tree.remove(old);
        const e = this.entry(layerId, o);
        map.set(o.id, e);
        tree.insert(e);
      }
      for (const id of delta.remove) {
        const old = map.get(id);
        if (!old) continue;
        tree.remove(old);
        map.delete(id);
      }
      this.version++;
      return;
    }
    // A big delta (a 5,000-object fill chunk, a 1,000-stamp drag frame): update the id map, then
    // either rebuild the tree in one bulk load (when the delta replaces a good share of the layer)
    // or remove the old boxes and bulk-insert the new ones as one packed subtree (ED4a 8). Both
    // answer every query exactly like one-by-one inserts.
    const olds: IndexedObject[] = [];
    const fresh = new Map<string, IndexedObject>();
    for (const o of delta.put) {
      const old = map.get(o.id);
      if (old && !fresh.has(o.id)) olds.push(old);
      const e = this.entry(layerId, o);
      map.set(o.id, e);
      fresh.set(o.id, e);
    }
    for (const id of delta.remove) {
      const old = map.get(id);
      if (!old) continue;
      if (!fresh.delete(id)) olds.push(old);
      map.delete(id);
    }
    if (olds.length + fresh.size >= map.size * REBUILD_SHARE) {
      tree.clear().load([...map.values()]);
    } else {
      for (const old of olds) tree.remove(old);
      tree.load([...fresh.values()]);
    }
    this.version++;
  }

  /** Re-box every object using `assetId` (its metadata arrived or changed). */
  refreshAsset(assetId: string): void {
    for (const [layerId, map] of this.entries) {
      const tree = this.trees.get(layerId)!;
      for (const [id, e] of map) {
        if (e.obj.asset !== assetId) continue;
        tree.remove(e);
        const n = this.entry(layerId, e.obj);
        map.set(id, n);
        tree.insert(n);
      }
    }
    this.version++;
  }

  get(layerId: string, id: string): PlacedObject | undefined {
    return this.entries.get(layerId)?.get(id)?.obj;
  }

  count(layerId?: string): number {
    if (layerId) return this.entries.get(layerId)?.size ?? 0;
    let n = 0;
    for (const m of this.entries.values()) n += m.size;
    return n;
  }

  /** Objects whose box overlaps `box` (image px), on one layer or all. */
  search(box: AABB, layerId?: string): IndexedObject[] {
    if (layerId) return this.trees.get(layerId)?.search(box) ?? [];
    const out: IndexedObject[] = [];
    for (const t of this.trees.values()) for (const e of t.search(box)) out.push(e);
    return out;
  }

  /** The topmost object (by `order`, highest wins) whose rect contains the point, or null. */
  hitTest(x: number, y: number, layerId: string, order: (a: PlacedObject, b: PlacedObject) => number): PlacedObject | null {
    let best: PlacedObject | null = null;
    for (const e of this.search({ minX: x, minY: y, maxX: x, maxY: y }, layerId)) {
      if (!objectContains(e.obj, this.catalog.get(e.obj.asset), x, y)) continue;
      if (!best || order(e.obj, best) > 0) best = e.obj;
    }
    return best;
  }

  /** Objects whose ANCHOR lies within `r` of (x, y) - the object eraser and scatter spacing. */
  withinRadius(x: number, y: number, r: number, layerId?: string): PlacedObject[] {
    const r2 = r * r;
    const out: PlacedObject[] = [];
    for (const e of this.search({ minX: x - r, minY: y - r, maxX: x + r, maxY: y + r }, layerId)) {
      const dx = e.obj.x - x;
      const dy = e.obj.y - y;
      if (dx * dx + dy * dy <= r2) out.push(e.obj);
    }
    return out;
  }

  private entry(layerId: string, o: PlacedObject): IndexedObject {
    const b = objectAABB(o, this.catalog.get(o.asset));
    // Anchors outside the box (odd art) still need to be found by withinRadius.
    return {
      minX: Math.min(b.minX, o.x),
      minY: Math.min(b.minY, o.y),
      maxX: Math.max(b.maxX, o.x),
      maxY: Math.max(b.maxY, o.y),
      layerId,
      obj: o,
    };
  }
}
