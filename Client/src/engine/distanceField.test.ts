import { describe, expect, it } from 'vitest';
import { FIELD_RANGE_WORLD, decodeFieldByte, encodeSignedField, landGridFromTiles, squaredDistanceTransform } from './distanceField';
import { SparseMaskTiles } from './maskTiles';

/** Brute-force reference: the exact nearest-target distance. */
function bruteSquared(width: number, height: number, isTarget: (i: number) => boolean): number[] {
  const targets: Array<[number, number]> = [];
  for (let i = 0; i < width * height; i++) if (isTarget(i)) targets.push([i % width, Math.floor(i / width)]);
  const out: number[] = [];
  for (let i = 0; i < width * height; i++) {
    const x = i % width;
    const y = Math.floor(i / width);
    let best = Infinity;
    for (const [tx, ty] of targets) best = Math.min(best, (tx - x) ** 2 + (ty - y) ** 2);
    out.push(best);
  }
  return out;
}

describe('squaredDistanceTransform', () => {
  it('matches brute force exactly on a random sparse grid', () => {
    const w = 37;
    const h = 23;
    let seed = 12345;
    const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const targets = new Uint8Array(w * h).map(() => (rand() < 0.03 ? 1 : 0));
    targets[0] = 1;
    const fast = squaredDistanceTransform(w, h, (i) => targets[i] === 1);
    const slow = bruteSquared(w, h, (i) => targets[i] === 1);
    expect(Array.from(fast)).toEqual(slow);
  });
});

describe('encodeSignedField', () => {
  it('all sea is 255, all land is 0', () => {
    expect(encodeSignedField(new Uint8Array(16), 4, 4, 4)[0]).toBe(255);
    expect(encodeSignedField(new Uint8Array(16).fill(1), 4, 4, 4)[0]).toBe(0);
  });

  it('is ~128 at the coast, rises out to sea and falls inland', () => {
    const size = 64;
    const land = new Uint8Array(size * size);
    for (let y = 0; y < size; y++) for (let x = 0; x < 32; x++) land[y * size + x] = 1; // west half land
    const field = encodeSignedField(land, size, size, 4);
    const row = 32 * size;
    expect(Math.abs(decodeFieldByte(field[row + 31]))).toBeLessThanOrEqual(4);
    expect(Math.abs(decodeFieldByte(field[row + 32]))).toBeLessThanOrEqual(4);
    expect(decodeFieldByte(field[row + 42])).toBeCloseTo(9.5 * 4, -1); // 10 texels out to sea
    expect(decodeFieldByte(field[row + 20])).toBeLessThan(-30); // inland
    expect(field[row + 42]).toBeGreaterThan(field[row + 35]);
    expect(field[row + 20]).toBeLessThan(field[row + 28]);
  });

  it('saturates beyond the encoded range', () => {
    const size = 256;
    const land = new Uint8Array(size * size);
    land[0] = 1;
    const field = encodeSignedField(land, size, size, 4);
    expect(field[size * size - 1]).toBe(255);
    expect(decodeFieldByte(255)).toBeCloseTo(FIELD_RANGE_WORLD, 0);
  });
});

describe('landGridFromTiles', () => {
  it('downsamples painted tiles into the right place of the whole-map grid', () => {
    const m = new SparseMaskTiles(); // 8192 world, 1:2, 512² tiles
    m.stampDab({ x: 5000, y: 3000, radius: 200, hardness: 1, mode: 'add', strength: 1 });
    const tiles = new Map<number, Uint8Array>();
    for (const k of m.keys()) tiles.set(k, m.getTileByKey(k)!);
    const { grid, width: size, height } = landGridFromTiles(tiles, m.tilesX, m.tilesY, m.tileSize, 2);
    expect(size).toBe(2048); // 1:4 of 8192
    expect(height).toBe(2048);
    expect(grid[Math.floor(3000 / 4) * size + Math.floor(5000 / 4)]).toBe(1);
    expect(grid[Math.floor(3000 / 4) * size + Math.floor(5300 / 4)]).toBe(0);
    expect(grid[0]).toBe(0);
  });
});
