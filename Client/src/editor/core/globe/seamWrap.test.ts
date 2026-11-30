import { describe, expect, it } from 'vitest';
import RBush from 'rbush';
import type { AABB } from '../objects/geometry';
import type { VectorCollection } from '../document/vector';
import { GlobeDirtyTiles } from './globeDirty';
import { SEAM_OBJECT_PAD, SEAM_VECTOR_PAD, seamOverhang, seamShifts, widenOverhang } from './seamWrap';

function indexes(objects: AABB[], vectors: Array<AABB & { coll: VectorCollection }>) {
  const o = new RBush<AABB>();
  o.load(objects);
  const v = new RBush<AABB & { coll: VectorCollection }>();
  v.load(vectors);
  return { objectIndex: { search: (b: AABB) => o.search(b) }, vectorIndex: { search: (b: AABB) => v.search(b) } };
}

const W = 4096;

describe('seamOverhang', () => {
  it('is zero when nothing is near an edge', () => {
    expect(seamOverhang(indexes([{ minX: 1000, minY: 10, maxX: 1100, maxY: 110 }], []), W)).toEqual({ left: 0, right: 0 });
  });

  it('a stamp across the right edge overhangs right by its part past W plus its shadow pad', () => {
    const o = seamOverhang(indexes([{ minX: W - 40, minY: 500, maxX: W + 60, maxY: 600 }], []), W);
    expect(o.right).toBe(60 + SEAM_OBJECT_PAD + 25);
    expect(o.left).toBe(0);
  });

  it('a label across the left edge overhangs left; pins and walls are ignored', () => {
    const o = seamOverhang(
      indexes([], [
        { minX: -80, minY: 0, maxX: 200, maxY: 40, coll: 'labels' },
        { minX: -500, minY: 0, maxX: 5, maxY: 5, coll: 'pins' },
        { minX: W - 10, minY: 0, maxX: W + 300, maxY: 5, coll: 'walls' },
      ]),
      W,
    );
    expect(o).toEqual({ left: 80 + SEAM_VECTOR_PAD, right: 0 });
  });
});

describe('seamShifts', () => {
  const o = { left: 100, right: 50 };
  it('draws the -W copy where the right overhang lands (left edge), +W where the left one lands', () => {
    expect(seamShifts(0, 1024, W, o)).toEqual([-W]);
    expect(seamShifts(W - 1024, W, W, o)).toEqual([W]);
    expect(seamShifts(0, W, W, o)).toEqual([-W, W]);
    expect(seamShifts(1024, 2048, W, o)).toEqual([]);
  });
  it('nothing on a flat map or with no overhang', () => {
    expect(seamShifts(0, W, W, null)).toEqual([]);
    expect(seamShifts(0, W, W, { left: 0, right: 0 })).toEqual([]);
  });
});

describe('GlobeDirtyTiles.wrapX', () => {
  it('an edit at the left edge also dirties the right edge column (and not when flat)', () => {
    const t = new GlobeDirtyTiles(4096, 2048, 8192, 4096, 1024);
    t.doneAll();
    expect(t.markImageRect({ x: 10, y: 100, width: 50, height: 50 }, 30)).toBe(1);
    t.doneAll();
    t.wrapX = true;
    expect(t.markImageRect({ x: 10, y: 100, width: 50, height: 50 }, 30)).toBe(2);
    expect(t.ordered((k) => k)).toEqual([3, 0]); // tile 3 = the last column of row 0
    t.doneAll();
    expect(t.markImageRect({ x: 8150, y: 100, width: 100, height: 10 })).toBe(2);
    t.doneAll();
    expect(t.markImageRect({ x: 3000, y: 100, width: 100, height: 10 }, 20)).toBe(1);
  });
});

describe('widenOverhang', () => {
  it('adds a draft label crossing the right edge, leaves an inside one alone', () => {
    const o = { left: 0, right: 0 };
    expect(widenOverhang(o, { minX: 3844, minY: 900, maxX: 4185, maxY: 1040 }, 4096)).toEqual({ left: 0, right: 4185 + SEAM_VECTOR_PAD - 4096 });
    expect(widenOverhang(o, { minX: 1000, minY: 0, maxX: 1200, maxY: 10 }, 4096)).toEqual(o);
    expect(widenOverhang({ left: 50, right: 7 }, { minX: -20, minY: 0, maxX: 30, maxY: 10 }, 4096)).toEqual({ left: 50, right: 7 });
    expect(widenOverhang({ left: 5, right: 7 }, { minX: -20, minY: 0, maxX: 30, maxY: 10 }, 4096)).toEqual({ left: 20 + SEAM_VECTOR_PAD, right: 7 });
    // and the left edge tile of the globe texture then gets the -W copy
    expect(seamShifts(0, 1024, 4096, widenOverhang(o, { minX: 3844, minY: 900, maxX: 4185, maxY: 1040 }, 4096))).toEqual([-4096]);
  });
});
