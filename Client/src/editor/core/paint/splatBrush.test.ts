import { describe, expect, it } from 'vitest';
import { SparseMaskTiles } from '../../../engine/maskTiles';
import { splatRasterId } from './materials';
import { SplatStroke, jitterOffset, type SplatDab, type SplatHost } from './splatBrush';

/** A bare SplatHost over plain stores (no editor, no undo capture). */
function host(slots: number): SplatHost & { raster: Map<string, SparseMaskTiles> } {
  const raster = new Map<string, SparseMaskTiles>();
  for (let j = 0; j < slots; j++) raster.set(splatRasterId('L', j), new SparseMaskTiles({ width: 4096, height: 4096, scale: 0.5, tileSize: 512 }));
  return { raster, strokeStores: (fn) => fn((id) => raster.get(id)!) };
}

const checksums = (h: ReturnType<typeof host>) => [...h.raster.values()].map((s) => s.checksum());

/** A wiggly stroke with jittered, overlapping dabs that cross tile seams. */
function strokeDabs(n: number, radius: number, flow: number): SplatDab[] {
  return Array.from({ length: n }, (_, i) => {
    const [jx, jy] = jitterOffset(i);
    return { x: 300 + i * 23 + jx * 40, y: 1024 + Math.round(Math.sin(i / 7) * 300) + jy * 40, radius, hardness: 0.3, flow };
  });
}

describe('SplatStroke.dabs (ED3a 2: one pass per pointer move)', () => {
  for (const slot of [2, -1]) {
    it(`gives the same bytes as dab-by-dab (${slot < 0 ? 'erase' : 'paint'}), in any batching`, () => {
      // Both start from the same painted state: material 0 in a broad band, material 1 over part.
      const setup = (h: ReturnType<typeof host>) => {
        new SplatStroke(h, 'L', 4, 0, 1).dabs(strokeDabs(140, 260, 1));
        new SplatStroke(h, 'L', 4, 1, 0.8).dabs(strokeDabs(60, 180, 0.5));
      };
      const dabs = strokeDabs(160, 128, 0.6);
      const a = host(4);
      setup(a);
      const one = new SplatStroke(a, 'L', 4, slot, 0.9);
      for (const d of dabs) one.dab(d);
      const b = host(4);
      setup(b);
      const merged = new SplatStroke(b, 'L', 4, slot, 0.9);
      // Uneven batches, like pointer moves of varying speed.
      for (let i = 0, k = 1; i < dabs.length; i += k, k = (k % 9) + 1) merged.dabs(dabs.slice(i, i + k));
      expect(checksums(b)).toEqual(checksums(a));
      const c = host(4);
      setup(c);
      new SplatStroke(c, 'L', 4, slot, 0.9).dabs(dabs);
      expect(checksums(c)).toEqual(checksums(a));
    });
  }

  it('writes each touched tile once per call', () => {
    const h = host(2);
    const s = new SplatStroke(h, 'L', 2, 0, 1);
    // Eight overlapping dabs inside one tile: one write, not eight.
    expect(s.dabs(Array.from({ length: 8 }, (_, i) => ({ x: 200 + i * 10, y: 200, radius: 40, hardness: 0.5, flow: 1 })))).toBe(1);
    expect(s.dabs([])).toBe(0);
  });
});
