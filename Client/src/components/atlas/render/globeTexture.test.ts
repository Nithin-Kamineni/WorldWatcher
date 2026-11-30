import { describe, expect, it } from 'vitest';
import { globeTextureWidth, levelSize, nearestFirst, pyramidLevelForWidth, tilePlacements } from './globeTexture';

describe('globe texture (Plan/10 GLB8)', () => {
  it('picks 8192 on a discrete GPU, 4096 on an iGPU / software renderer', () => {
    expect(globeTextureWidth({ maxTexture: 16384, renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Laptop GPU Direct3D11)', renderWidth: 8192 })).toBe(8192);
    expect(globeTextureWidth({ maxTexture: 16384, renderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11)', renderWidth: 8192 })).toBe(4096);
    expect(globeTextureWidth({ maxTexture: 8192, renderer: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))', renderWidth: 8192 })).toBe(4096);
    expect(globeTextureWidth({ maxTexture: 16384, renderer: 'NVIDIA', deviceMemoryGb: 4, renderWidth: 8192 })).toBe(4096);
  });
  it('never wider than the render needs or the GPU allows', () => {
    expect(globeTextureWidth({ maxTexture: 16384, renderer: 'NVIDIA', renderWidth: 4096 })).toBe(4096);
    expect(globeTextureWidth({ maxTexture: 16384, renderer: 'NVIDIA', renderWidth: 3000 })).toBe(4096);
    expect(globeTextureWidth({ maxTexture: 16384, renderer: 'NVIDIA', renderWidth: 1500 })).toBe(2048);
    expect(globeTextureWidth({ maxTexture: 4096, renderer: 'NVIDIA', renderWidth: 16384 })).toBe(4096);
  });
  it('chooses the finest pyramid level that fits', () => {
    expect(pyramidLevelForWidth(8192, 6, 8192)).toBe(0);
    expect(pyramidLevelForWidth(8192, 6, 4096)).toBe(1);
    expect(pyramidLevelForWidth(8192, 6, 1024)).toBe(3);
    expect(pyramidLevelForWidth(8192, 3, 256)).toBe(2); // clamped to the coarsest
    expect(pyramidLevelForWidth(5000, 5, 4096)).toBe(1);
    expect(levelSize(5000, 2500, 1)).toEqual({ width: 2500, height: 1250 });
  });
  it('tiles abut exactly and cover the canvas', () => {
    for (const [rw, rh, level, cw] of [[8192, 4096, 1, 4096], [5000, 2500, 1, 4096], [4096, 2048, 2, 1024]] as const) {
      const ch = Math.round((cw * rh) / rw);
      const tiles = tilePlacements(rw, rh, level, 512, cw, ch);
      let area = 0;
      for (const t of tiles) area += t.dw * t.dh;
      expect(area).toBe(cw * ch);
      const right = Math.max(...tiles.map((t) => t.dx + t.dw));
      const bottom = Math.max(...tiles.map((t) => t.dy + t.dh));
      expect([right, bottom]).toEqual([cw, ch]);
      // Each tile starts where its left / upper neighbour ends.
      for (const t of tiles) {
        const left = tiles.find((o) => o.ty === t.ty && o.tx === t.tx - 1);
        if (left) expect(left.dx + left.dw).toBe(t.dx);
        const up = tiles.find((o) => o.tx === t.tx && o.ty === t.ty - 1);
        if (up) expect(up.dy + up.dh).toBe(t.dy);
      }
    }
  });
  it('loads nearest the view first, across the seam', () => {
    const tiles = tilePlacements(8192, 4096, 1, 512, 4096, 2048);
    const order = nearestFirst(tiles, 10, 1024, 4096);
    // The far-right column is next to x = 10 across the seam.
    expect(order.slice(0, 4).map((t) => t.tx).sort((a, b) => a - b)).toEqual([0, 0, 7, 7]);
  });
});
