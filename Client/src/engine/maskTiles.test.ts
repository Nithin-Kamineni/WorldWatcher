import { describe, expect, it } from 'vitest';
import { SparseMaskTiles, StrokeSampler, tileCoords, tileKey } from './maskTiles';

describe('SparseMaskTiles', () => {
  it('an 8192² map at 1:2 is 8x8 tiles of 512², each covering 1024 world px', () => {
    const m = new SparseMaskTiles();
    expect(m.tilesPerSide).toBe(8);
    expect(m.tileWorldSize).toBe(1024);
    expect(m.tileCount).toBe(0);
    expect(m.byteSize).toBe(0);
  });

  it('keys round-trip', () => {
    expect(tileCoords(tileKey(7, 3))).toEqual([7, 3]);
  });

  it('a dab only creates the tiles it touches', () => {
    const m = new SparseMaskTiles();
    m.stampDab({ x: 500, y: 500, radius: 100, hardness: 0.8, mode: 'add', strength: 1 });
    expect(m.tileCount).toBe(1);
    expect(m.sample(500, 500)).toBe(255);
    expect(m.sample(700, 500)).toBe(0);
    expect(m.byteSize).toBe(512 * 512);
  });

  it('a dab across a tile corner writes all four tiles, seamlessly', () => {
    const m = new SparseMaskTiles();
    const changed = m.stampDab({ x: 1024, y: 1024, radius: 64, hardness: 1, mode: 'add', strength: 1 });
    expect(changed.length).toBe(4);
    expect(m.sample(1020, 1020)).toBe(255);
    expect(m.sample(1028, 1028)).toBe(255);
    expect(m.sample(1020, 1028)).toBe(255);
  });

  it('falloff is soft at the rim and monotonic toward the centre', () => {
    const m = new SparseMaskTiles();
    m.stampDab({ x: 2000, y: 2000, radius: 200, hardness: 0, mode: 'add', strength: 1 });
    const centre = m.sample(2000, 2000);
    const mid = m.sample(2100, 2000);
    const rim = m.sample(2190, 2000);
    expect(centre).toBeGreaterThan(mid);
    expect(mid).toBeGreaterThan(rim);
    expect(m.sample(2210, 2000)).toBe(0);
  });

  it('erase never creates tiles and clears painted ones', () => {
    const m = new SparseMaskTiles();
    m.stampDab({ x: 3000, y: 3000, radius: 50, hardness: 1, mode: 'erase', strength: 1 });
    expect(m.tileCount).toBe(0);
    m.stampDab({ x: 3000, y: 3000, radius: 50, hardness: 1, mode: 'add', strength: 1 });
    m.stampDab({ x: 3000, y: 3000, radius: 50, hardness: 1, mode: 'erase', strength: 1 });
    expect(m.sample(3000, 3000)).toBe(0);
  });

  it('clips at the world edge without throwing', () => {
    const m = new SparseMaskTiles();
    expect(() => m.stampDab({ x: -10, y: 8190, radius: 300, hardness: 0.5, mode: 'add', strength: 1 })).not.toThrow();
    expect(m.sample(0, 8191)).toBeGreaterThan(0);
  });

  it('tracks dirty tiles separately for the renderer and the field worker', () => {
    const m = new SparseMaskTiles();
    m.stampDab({ x: 100, y: 100, radius: 20, hardness: 1, mode: 'add', strength: 1 });
    expect(m.drainDirty()).toEqual([tileKey(0, 0)]);
    expect(m.drainDirty()).toEqual([]);
    expect(m.drainDirtyForField()).toEqual([tileKey(0, 0)]);
    m.markAllDirty();
    expect(m.drainDirty()).toEqual([tileKey(0, 0)]);
    expect(m.drainDirtyForField()).toEqual([]);
  });

  it('a no-op dab (already full) marks nothing dirty', () => {
    const m = new SparseMaskTiles();
    m.stampDab({ x: 100, y: 100, radius: 20, hardness: 1, mode: 'add', strength: 1 });
    m.drainDirty();
    expect(m.stampDab({ x: 100, y: 100, radius: 20, hardness: 1, mode: 'add', strength: 1 })).toEqual([]);
    expect(m.drainDirty()).toEqual([]);
  });

  it('checksum is stable for equal content and changes with content', () => {
    const a = new SparseMaskTiles();
    const b = new SparseMaskTiles();
    for (const m of [a, b]) m.stampDab({ x: 4000, y: 4000, radius: 300, hardness: 0.3, mode: 'add', strength: 1 });
    expect(a.checksum()).toBe(b.checksum());
    b.stampDab({ x: 6000, y: 6000, radius: 30, hardness: 1, mode: 'add', strength: 1 });
    expect(a.checksum()).not.toBe(b.checksum());
  });

  it('setTile rejects the wrong size', () => {
    const m = new SparseMaskTiles();
    expect(() => m.setTile(0, 0, new Uint8Array(10))).toThrow();
  });
});

describe('StrokeSampler', () => {
  it('spaces dabs evenly however the moves are split', () => {
    const one = new StrokeSampler(40, 0.25); // 10 px spacing
    const many = new StrokeSampler(40, 0.25);
    const a = [...one.begin(0, 0), ...one.move(100, 0)];
    const b = [...many.begin(0, 0)];
    for (let x = 3; x <= 100; x += 3) b.push(...many.move(x, 0));
    b.push(...many.move(100, 0));
    expect(a.map((p) => Math.round(p.x))).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
    expect(b.map((p) => Math.round(p.x))).toEqual(a.map((p) => Math.round(p.x)));
  });

  it('a zero-length move emits nothing', () => {
    const s = new StrokeSampler(10);
    s.begin(5, 5);
    expect(s.move(5, 5)).toEqual([]);
  });
});
