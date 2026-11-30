import { describe, expect, it } from 'vitest';
import { cleanCategory, cropRgba, stampAnchorImagePx, stampRenderRect, trimRect } from './stampFromSelection';

describe('save as stamp', () => {
  it('renders the selection box plus a margin, scaled down when huge', () => {
    expect(stampRenderRect({ minX: 100, minY: 200, maxX: 300, maxY: 260 }, 10)).toEqual({ x: 90, y: 190, w: 220, h: 80, scale: 1 });
    const big = stampRenderRect({ minX: 0, minY: 0, maxX: 10000, maxY: 2000 }, 0, 4096);
    expect(big.scale).toBeCloseTo(0.4096, 6);
    expect(big.w).toBe(4096);
  });

  it('trims to the opaque pixels and crops them out', () => {
    const w = 6;
    const h = 5;
    const px = new Uint8Array(w * h * 4);
    const put = (x: number, y: number, a: number) => px.set([10 * x, 10 * y, 7, a], (y * w + x) * 4);
    put(2, 1, 255);
    put(4, 3, 128);
    put(5, 4, 2); // below the threshold
    const r = trimRect(px, w, h)!;
    expect(r).toEqual({ x: 2, y: 1, w: 3, h: 3 });
    const c = cropRgba(px, w, r);
    expect(c.length).toBe(3 * 3 * 4);
    expect([...c.subarray(0, 4)]).toEqual([20, 10, 7, 255]);
    expect([...c.subarray((2 * 3 + 2) * 4, (2 * 3 + 2) * 4 + 4)]).toEqual([40, 30, 7, 128]);
    expect(trimRect(new Uint8Array(16), 2, 2)).toBeNull();
  });

  it('places the anchor at the bottom centre of the trimmed image', () => {
    const render = { x: 90, y: 190, w: 220, h: 80, scale: 1 };
    expect(stampAnchorImagePx(render, { x: 10, y: 10, w: 200, h: 60 })).toEqual({ x: 200, y: 260 });
    expect(cleanCategory('  Trees ')).toBe('trees');
    expect(cleanCategory('')).toBe('custom');
  });
});
