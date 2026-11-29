import { describe, expect, it } from 'vitest';
import { testAsset, type EditorAssetInfo } from '../assets/types';
import { compareDrawOrder, type PlacedObject } from '../document/objects';
import { objectQuad, type Pt } from './geometry';
import { applyStyle } from './style';
import {
  alignObjects,
  clampScaleFactor,
  distributeObjects,
  flipObjects,
  moveObjects,
  normAngle,
  orderObjects,
  pointInPolygon,
  rotateObjects,
  rotatePoint,
  scaleObjects,
  selectionBounds,
  snapAngle,
  tidy,
  units,
} from './transform';

// An off-centre anchor and a non-square sprite make any wrong composition visible.
const ASSETS: Record<string, EditorAssetInfo> = {
  a: testAsset('a', { width: 80, height: 40, anchorX: 0.25, anchorY: 0.9, defaultScale: 1.5 }),
  sq: testAsset('sq', { width: 10, height: 10, anchorX: 0.5, anchorY: 0.5 }),
};
const lookup = (id: string) => ASSETS[id];

const OBJS: PlacedObject[] = [
  { id: '1', asset: 'a', x: 100, y: 200 },
  { id: '2', asset: 'a', x: 300, y: 120, rot: 0.7, scale: 0.8 },
  { id: '3', asset: 'a', x: 220, y: 330, rot: -2.1, flipX: true },
  { id: '4', asset: 'a', x: 50, y: 60, rot: 1.2, flipY: true, scale: 1.7 },
  { id: '5', asset: 'a', x: 400, y: 400, flipX: true, flipY: true },
];

const near = (a: Pt, b: Pt) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};
const quads = (objs: PlacedObject[]) => objs.map((o) => objectQuad(o, lookup(o.asset)));

describe('set transforms compose with the geometry model', () => {
  const pivot = { x: 211, y: 187 };

  it('rotate about a pivot = rotating every drawn corner about it (flipped and rotated objects too)', () => {
    for (const t of [0.3, Math.PI / 2, -2.5, Math.PI]) {
      const after = quads(rotateObjects(OBJS, t, pivot));
      quads(OBJS).forEach((q, i) => q.forEach((p, j) => near(after[i][j], rotatePoint(p, t, pivot))));
    }
  });

  it('scale about a pivot = scaling every corner about it', () => {
    const k = 1.75;
    const after = quads(scaleObjects(OBJS, k, pivot));
    quads(OBJS).forEach((q, i) => q.forEach((p, j) => near(after[i][j], { x: pivot.x + (p.x - pivot.x) * k, y: pivot.y + (p.y - pivot.y) * k })));
  });

  it('flip left-right / top-bottom mirrors every corner', () => {
    const fx = quads(flipObjects(OBJS, 'x', pivot));
    const fy = quads(flipObjects(OBJS, 'y', pivot));
    quads(OBJS).forEach((q, i) =>
      q.forEach((p, j) => {
        // The same sprite corner lands on the mirror image of where it was.
        near(fx[i][j], { x: 2 * pivot.x - p.x, y: p.y });
        near(fy[i][j], { x: p.x, y: 2 * pivot.y - p.y });
      }),
    );
  });

  it('flipping twice is the identity, and a flipped bounds box stays put', () => {
    const b = selectionBounds(OBJS, lookup)!;
    const c = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
    const once = flipObjects(OBJS, 'x', c);
    const b1 = selectionBounds(once, lookup)!;
    expect(b1.minX).toBeCloseTo(b.minX, 6);
    expect(b1.maxX).toBeCloseTo(b.maxX, 6);
    const twice = flipObjects(once, 'x', c);
    twice.forEach((o, i) => {
      expect(o.flipX ?? false).toBe(OBJS[i].flipX ?? false);
      expect(o.rot ?? 0).toBeCloseTo(OBJS[i].rot ?? 0, 9);
      near(o, OBJS[i]);
    });
  });

  it('4 x 90 deg comes back exactly, rot 0 / scale 1 are omitted', () => {
    let s = OBJS.slice(0, 1);
    for (let i = 0; i < 4; i++) s = rotateObjects(s, Math.PI / 2, pivot);
    expect(s[0].rot).toBeUndefined();
    near(s[0], OBJS[0]);
    expect(scaleObjects(scaleObjects(OBJS.slice(0, 1), 2, pivot), 0.5, pivot)[0].scale).toBeUndefined();
    expect(tidy({ id: 'x', asset: 'a', x: 0, y: 0, rot: 0, scale: 1, flipX: false })).toEqual({ id: 'x', asset: 'a', x: 0, y: 0 });
  });

  it('move, angle helpers, scale clamp', () => {
    expect(moveObjects(OBJS, 5, -3).map((o) => [o.x, o.y])).toEqual(OBJS.map((o) => [o.x + 5, o.y - 3]));
    expect(normAngle(3 * Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(normAngle(-Math.PI)).toBeCloseTo(Math.PI, 12);
    expect((snapAngle(0.29, 15) * 180) / Math.PI).toBeCloseTo(15, 9);
    // Object 2 is at 0.8: a factor that would take it under the minimum is clamped.
    expect(clampScaleFactor(OBJS, 0.0001)).toBeCloseTo(0.02 / 0.8, 9);
    expect(scaleObjects(OBJS, 0.0001, pivot).every((o) => (o.scale ?? 1) >= 0.02 - 1e-12)).toBe(true);
  });
});

describe('align and distribute', () => {
  const sq = (id: string, x: number, y: number, group?: string): PlacedObject => ({ id, asset: 'sq', x, y, ...(group ? { group } : {}) });
  const set = [sq('a', 10, 10), sq('b', 50, 30), sq('c', 100, 80)];

  it('aligns every unit to the selection box', () => {
    const at = (mode: Parameters<typeof alignObjects>[2]) => {
      const moved = new Map(alignObjects(set, lookup, mode).map((o) => [o.id, o]));
      return set.map((o) => moved.get(o.id) ?? o);
    };
    expect(at('left').map((o) => o.x)).toEqual([10, 10, 10]);
    expect(at('right').map((o) => o.x)).toEqual([100, 100, 100]);
    expect(at('centre').map((o) => o.x)).toEqual([55, 55, 55]);
    expect(at('top').map((o) => o.y)).toEqual([10, 10, 10]);
    expect(at('bottom').map((o) => o.y)).toEqual([80, 80, 80]);
    expect(at('middle').map((o) => o.y)).toEqual([45, 45, 45]);
    // Only what moved comes back.
    expect(alignObjects(set, lookup, 'left').map((o) => o.id)).toEqual(['b', 'c']);
  });

  it('aligns to an explicit target (the canvas)', () => {
    expect(alignObjects([sq('a', 10, 10)], lookup, 'right', { minX: 0, minY: 0, maxX: 1000, maxY: 1000 })[0].x).toBe(995);
  });

  it('a group moves as one unit', () => {
    const g = [sq('a', 10, 10, 'G'), sq('b', 30, 10, 'G'), sq('c', 100, 50)];
    expect(units(g).map((u) => u.map((o) => o.id))).toEqual([['a', 'b'], ['c']]);
    const moved = alignObjects(g, lookup, 'right');
    // The group's box (5..35) moves so its right edge meets 105: +70 for both members.
    expect(moved.map((o) => [o.id, o.x])).toEqual([
      ['a', 80],
      ['b', 100],
    ]);
  });

  it('distributes centres evenly, outermost units stay', () => {
    const d = [sq('a', 0, 0), sq('b', 10, 5), sq('c', 90, 7), sq('d', 30, 9)];
    const moved = new Map(distributeObjects(d, lookup, 'x').map((o) => [o.id, o]));
    const xs = d.map((o) => (moved.get(o.id) ?? o).x);
    expect(xs).toEqual([0, 30, 90, 60]);
    expect(moved.has('a')).toBe(false);
    expect(distributeObjects(d.slice(0, 2), lookup, 'x')).toEqual([]);
    const v = new Map(distributeObjects(d, lookup, 'y').map((o) => [o.id, o]));
    expect(d.map((o) => (v.get(o.id) ?? o).y)).toEqual([0, 3, 6, 9]);
  });
});

describe('draw order via z', () => {
  const layer: PlacedObject[] = [
    { id: 'a', asset: 'sq', x: 0, y: 10 },
    { id: 'b', asset: 'sq', x: 0, y: 20, z: 2 },
    { id: 'c', asset: 'sq', x: 0, y: 30, z: -1 },
    { id: 'd', asset: 'sq', x: 0, y: 40 },
  ];
  const sorted = (l: PlacedObject[]) => l.slice().sort((x, y) => compareDrawOrder(x, y, true)).map((o) => o.id);
  const apply = (put: PlacedObject[]) => layer.map((o) => put.find((p) => p.id === o.id) ?? o);

  it('to front / to back go past every other object, keeping their own order', () => {
    const sel = [layer[0], layer[3]];
    expect(sorted(apply(orderObjects(sel, layer, 'front')))).toEqual(['c', 'b', 'a', 'd']);
    expect(sorted(apply(orderObjects(sel, layer, 'back')))).toEqual(['a', 'd', 'c', 'b']);
  });

  it('forward / backward move one z band; z 0 is omitted', () => {
    expect(orderObjects([layer[0]], layer, 'forward')).toEqual([{ ...layer[0], z: 1 }]);
    expect(orderObjects([layer[2]], layer, 'forward')).toEqual([{ id: 'c', asset: 'sq', x: 0, y: 30 }]);
    expect(sorted(apply(orderObjects([layer[1]], layer, 'backward')))).toEqual(['c', 'a', 'd', 'b']);
  });

  it('already in front: nothing changes', () => {
    expect(orderObjects([layer[1]], layer, 'front')).toEqual([]);
  });
});

describe('style', () => {
  const o: PlacedObject = { id: 'x', asset: 'a', x: 0, y: 0 };
  it('sets and resets each field, omitting defaults', () => {
    const c = applyStyle(o, { colour: { slot: 1, value: '#ff0000' } });
    expect(c.colours).toEqual([null, '#ff0000', null]);
    expect(applyStyle(c, { colour: { slot: 1, value: null } })).toEqual(o);
    expect(applyStyle(o, { hsv: { h: 30, s: 1.2, v: 0.9 } }).hsv).toEqual({ h: 30, s: 1.2, v: 0.9 });
    expect(applyStyle(o, { hsv: { h: 0, s: 1, v: 1 } })).toBe(o);
    expect(applyStyle(o, { tint: { colour: '#00ff00', amount: 0 } })).toBe(o);
    expect(applyStyle(o, { outline: { width: 2, colour: '#000000' } }).outline).toEqual({ width: 2, colour: '#000000' });
    const off = applyStyle(o, { shadow: null });
    expect(off.shadow).toBeNull();
    expect('shadow' in applyStyle(off, { shadow: 'inherit' })).toBe(false);
    expect(applyStyle(o, { shadow: { dx: 1, dy: 2, blur: 3, opacity: 2 } }).shadow).toEqual({ dx: 1, dy: 2, blur: 3, opacity: 1 });
    expect(applyStyle(o, { colours: ['#zzzzzz', null, null] })).toBe(o);
  });
});

describe('pointInPolygon', () => {
  it('even-odd', () => {
    const sq = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ];
    expect(pointInPolygon({ x: 5, y: 5 }, sq)).toBe(true);
    expect(pointInPolygon({ x: 15, y: 5 }, sq)).toBe(false);
  });
});
