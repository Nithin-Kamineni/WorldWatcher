import { describe, expect, it } from 'vitest';
import { applyObjectDelta, compareDrawOrder, invertObjectDelta, normalizeObject, normalizeObjects, type PlacedObject } from './objects';

const o = (id: string, x = 0, y = 0, extra: Partial<PlacedObject> = {}): PlacedObject => ({ id, asset: 'a', x, y, ...extra });

describe('placed objects', () => {
  it('normalizes and drops junk', () => {
    expect(normalizeObject({ id: 'x', asset: 'a', x: 1, y: 2, rot: 0, scale: 1, junk: 5 })).toEqual({ id: 'x', asset: 'a', x: 1, y: 2 });
    expect(normalizeObject({ id: 'x', asset: 'a', x: 'no', y: 2 })).toBeNull();
    expect(normalizeObjects([o('a'), o('a', 5), null, { id: 'b' }])).toEqual([o('a')]);
    expect(normalizeObject({ ...o('c'), colours: ['#ff0000', 'bad', null], shadow: null })).toEqual({ ...o('c'), colours: ['#ff0000', null, null], shadow: null });
  });

  it('applies and inverts a delta', () => {
    const before = [o('a', 1), o('b', 2), o('c', 3)];
    const delta = { put: [o('b', 20), o('d', 4)], remove: ['a'] };
    const after = applyObjectDelta(before, delta);
    expect(after.map((x) => x.id)).toEqual(['b', 'c', 'd']);
    expect(after[1]).toBe(before[2]); // untouched keeps identity
    const back = applyObjectDelta(after, invertObjectDelta(before, delta));
    expect([...back].sort((p, q) => p.id.localeCompare(q.id))).toEqual(before);
  });

  it('put + remove of the same id in one delta inverts to the before', () => {
    const before = [o('a', 1)];
    const delta = { put: [o('a', 9), o('n')], remove: ['a', 'n'] };
    const after = applyObjectDelta(before, delta);
    expect(after).toEqual([]);
    expect(applyObjectDelta(after, invertObjectDelta(before, delta))).toEqual(before);
  });

  it('draw order: z, then y when y-sorting, then id', () => {
    const list = [o('b', 0, 5), o('a', 0, 9), o('c', 0, 1, { z: 1 })];
    expect([...list].sort((p, q) => compareDrawOrder(p, q, true)).map((x) => x.id)).toEqual(['b', 'a', 'c']);
    expect([...list].sort((p, q) => compareDrawOrder(p, q, false)).map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });
});
