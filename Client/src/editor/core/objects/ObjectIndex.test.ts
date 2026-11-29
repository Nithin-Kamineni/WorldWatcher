import { describe, expect, it } from 'vitest';
import { StaticAssetCatalog, testAsset } from '../assets/types';
import { compareDrawOrder, type ObjectDelta, type PlacedObject } from '../document/objects';
import { imageToLocal, localToImage, objectAABB, objectContains, spriteFrame } from './geometry';
import { ObjectIndex } from './ObjectIndex';

const cat = new StaticAssetCatalog([testAsset('tree'), testAsset('big', { width: 200, height: 100, anchorX: 0.5, anchorY: 0.5 })]);

function fakeEditor(objects: Record<string, PlacedObject[]>) {
  let l: ((layerId: string | null, d: ObjectDelta | null) => void) | null = null;
  return {
    doc: { objects },
    onObjects(fn: typeof l & object) {
      l = fn;
      return () => (l = null);
    },
    emit(layerId: string, d: ObjectDelta) {
      l?.(layerId, d);
    },
  };
}

describe('object geometry', () => {
  it('anchors, scales, flips and rotates about the anchor', () => {
    const o: PlacedObject = { id: 'a', asset: 'tree', x: 100, y: 100 };
    expect(objectAABB(o, cat.get('tree'))).toEqual({ minX: 68, minY: 36, maxX: 132, maxY: 100 });
    expect(objectAABB({ ...o, scale: 2 }, cat.get('tree'))).toEqual({ minX: 36, minY: -28, maxX: 164, maxY: 100 });
    const rotated = objectAABB({ ...o, rot: Math.PI / 2 }, cat.get('tree'));
    expect(rotated.minX).toBeCloseTo(100);
    expect(rotated.maxX).toBeCloseTo(164);
    expect(objectContains(o, cat.get('tree'), 100, 90)).toBe(true);
    expect(objectContains(o, cat.get('tree'), 100, 110)).toBe(false);
  });

  it('imageToLocal inverts localToImage under any transform', () => {
    const asset = cat.get('big');
    const f = spriteFrame(asset);
    const o: PlacedObject = { id: 'a', asset: 'big', x: 10, y: -4, rot: 0.7, flipX: true, flipY: true, scale: 1.7 };
    const p = localToImage(o, f, 1.7, 33, 71);
    const back = imageToLocal(o, f, 1.7, p.x, p.y);
    expect(back.x).toBeCloseTo(33);
    expect(back.y).toBeCloseTo(71);
  });
});

describe('ObjectIndex', () => {
  it('indexes, follows deltas and hit-tests the topmost', () => {
    const ed = fakeEditor({ L: [{ id: 'a', asset: 'tree', x: 100, y: 100 }, { id: 'b', asset: 'tree', x: 110, y: 110 }] });
    const idx = new ObjectIndex(cat);
    idx.attach(ed);
    expect(idx.count('L')).toBe(2);
    const order = (p: PlacedObject, q: PlacedObject) => compareDrawOrder(p, q, true);
    // Both contain (105, 95); b is lower on screen (y 110) so it draws on top.
    expect(idx.hitTest(105, 95, 'L', order)?.id).toBe('b');
    ed.emit('L', { put: [{ id: 'b', asset: 'tree', x: 500, y: 500 }], remove: ['a'] });
    expect(idx.count('L')).toBe(1);
    expect(idx.hitTest(105, 95, 'L', order)).toBeNull();
    expect(idx.withinRadius(505, 505, 10).map((o) => o.id)).toEqual(['b']);
    expect(idx.search({ minX: 0, minY: 0, maxX: 1000, maxY: 1000 }, 'other')).toEqual([]);
  });

  it('handles 50k objects quickly', () => {
    const list: PlacedObject[] = [];
    for (let i = 0; i < 50_000; i++) list.push({ id: `o${i}`, asset: 'tree', x: (i % 250) * 32, y: Math.floor(i / 250) * 40 });
    const idx = new ObjectIndex(cat);
    const t0 = performance.now();
    idx.rebuild({ L: list });
    const built = performance.now() - t0;
    expect(idx.count()).toBe(50_000);
    expect(built).toBeLessThan(500);
    expect(idx.search({ minX: 0, minY: 0, maxX: 320, maxY: 400 }).length).toBeGreaterThan(50);
  });
});
