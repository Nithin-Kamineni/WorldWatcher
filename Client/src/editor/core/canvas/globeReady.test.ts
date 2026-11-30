import { describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import type { MapProjectDoc } from '../document/types';
import { UNEXPLORED_LAYER_ID, findUnexploredLayer } from '../document/unexplored';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { complement, equatorLength, globePosition, globeSize, paddingMaskRects, perPixelForEquator, planGlobeReady, rectMaxLatitude } from './globeReady';
import { applyGlobeReady, GLOBE_READY_LABEL } from './globeReadyCommand';
import { mapCanvasSpec, planResize } from './resize';

describe('make globe-ready maths', () => {
  it('3000x2000 -> 4000x2000 at each horizontal position (offsets snapped to 8 px, the map always fits)', () => {
    const at = (x: number) => planGlobeReady({ width: 3000, height: 2000 }, { x, y: 0.5 });
    for (const x of [0, 0.25, 0.5, 0.75, 1]) {
      const gp = at(x);
      expect(gp.to).toEqual({ width: 4000, height: 2000 });
      expect(gp.already).toBe(false);
      expect(gp.plan).toMatchObject({ sx: 1, sy: 1, scaleContent: false, oy: 0, to: { width: 4000, height: 2000 } });
      expect(gp.plan!.ox % 8).toBe(0);
      expect(gp.kept.x + gp.kept.width).toBeLessThanOrEqual(4000);
    }
    expect(at(0).kept).toEqual({ x: 0, y: 0, width: 3000, height: 2000 });
    expect(at(0).padding).toEqual([{ x: 3000, y: 0, width: 1000, height: 2000 }]);
    expect(at(1).kept.x).toBe(1000);
    expect(at(1).padding).toEqual([{ x: 0, y: 0, width: 1000, height: 2000 }]);
    expect(at(0.5).kept.x).toBe(504);
    expect(at(0.5).padding).toEqual([
      { x: 0, y: 0, width: 504, height: 2000 },
      { x: 3504, y: 0, width: 496, height: 2000 },
    ]);
    // The 9 resize anchors work too.
    expect(planGlobeReady({ width: 3000, height: 2000 }, 'w').kept.x).toBe(0);
    expect(planGlobeReady({ width: 3000, height: 2000 }, 'e').kept.x).toBe(1000);
    expect(globePosition('se')).toEqual({ x: 1, y: 1 });
    expect(globePosition(null)).toEqual({ x: 0.5, y: 0.5 });
    expect(globePosition({ x: 7 })).toEqual({ x: 1, y: 0.5 });
  });

  it('a map taller than 1:2 pads its width; one wider than 2:1 pads its height', () => {
    expect(globeSize(1000, 2000)).toEqual({ width: 4000, height: 2000 });
    const tall = planGlobeReady({ width: 1000, height: 2000 }, { x: 0.5 });
    expect(tall.plan).toMatchObject({ ox: 1504, oy: 0 });
    expect(tall.padding.reduce((a, r) => a + r.width * r.height, 0)).toBe(4000 * 2000 - 1000 * 2000);

    expect(globeSize(6000, 2000)).toEqual({ width: 6000, height: 3000 });
    expect(globeSize(6001, 2000)).toEqual({ width: 6002, height: 3001 });
    const wide = planGlobeReady({ width: 6000, height: 2000 }, { y: 0 });
    expect(wide.to).toEqual({ width: 6000, height: 3000 });
    expect(wide.kept).toEqual({ x: 0, y: 0, width: 6000, height: 2000 });
    expect(wide.padding).toEqual([{ x: 0, y: 2000, width: 6000, height: 1000 }]);
    const mid = planGlobeReady({ width: 6000, height: 2000 }, { y: 0.5 });
    expect(mid.padding).toEqual([
      { x: 0, y: 0, width: 6000, height: 504 },
      { x: 0, y: 2504, width: 6000, height: 496 },
    ]);
  });

  it('already 2:1 = nothing to pad; too big for 16384 = refused', () => {
    const same = planGlobeReady({ width: 8192, height: 4096 });
    expect(same).toMatchObject({ already: true, tooBig: false, plan: null, padding: [] });
    const big = planGlobeReady({ width: 9000, height: 9000 });
    expect(big).toMatchObject({ tooBig: true, plan: null, to: { width: 18000, height: 9000 } });
  });

  it('padding in mask px (1:4): the old map is ceil-ed outward, the rest is padding', () => {
    const gp = planGlobeReady({ width: 3000, height: 2000 }, { x: 0.5 });
    expect(paddingMaskRects(gp, 0.25)).toEqual([
      { x: 0, y: 0, width: 126, height: 500 },
      { x: 876, y: 0, width: 124, height: 500 },
    ]);
    expect(paddingMaskRects(planGlobeReady({ width: 8192, height: 4096 }), 0.25)).toEqual([]);
    expect(complement({ width: 10, height: 10 }, { x: 2, y: 3, width: 4, height: 4 })).toEqual([
      { x: 0, y: 0, width: 10, height: 3 },
      { x: 0, y: 7, width: 10, height: 3 },
      { x: 0, y: 3, width: 2, height: 4 },
      { x: 6, y: 3, width: 4, height: 4 },
    ]);
  });

  it('a plain resize keeps a globe map a globe only while it stays 2:1', () => {
    const c = createDocument({ mode: 'atlas', width: 2048, height: 1024, projection: 'equirect' }).canvas;
    expect(mapCanvasSpec(planResize(c, { width: 4096, height: 2048 }, 'c', true), c).projection).toBe('equirect');
    expect(mapCanvasSpec(planResize(c, { width: 3000, height: 1024 }, 'c', false), c).projection).toBeUndefined();
  });

  it('latitude of a crop, equator length and units per px', () => {
    expect(rectMaxLatitude({ height: 4096 }, { y: 1024, height: 2048 })).toBe(45);
    expect(rectMaxLatitude({ height: 4096 }, { y: 0, height: 100 })).toBe(90);
    expect(rectMaxLatitude({ height: 4096 }, { y: 2048 - 100, height: 200 })).toBeCloseTo(4.39, 2);
    expect(perPixelForEquator(8192, 40000)).toBeCloseTo(4.8828, 4);
    expect(equatorLength(8192, perPixelForEquator(8192, 40000))).toBeCloseTo(40000, 6);
  });
});

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

async function open(doc: MapProjectDoc): Promise<Editor> {
  return Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
}

describe('make globe-ready on an editor', () => {
  it('pads 3000x2000 to 4000x2000, sets equirect, marks the padding unexplored - ONE undo step', async () => {
    const ed = await open(createDocument({ mode: 'atlas', width: 3000, height: 2000 }));
    // Some land at the old top-left corner, to see it move.
    await ed.editRaster('land', 'Paint', (s) => {
      s.writeRegion(0, 0, 8, 8, new Uint8Array(64).fill(255), 'set');
    });
    const before = ed.history.snapshot().labels.length;
    const out = await applyGlobeReady(ed, { position: { x: 0.5 }, markUnexplored: true });
    expect(out).toMatchObject({ action: 'padded', width: 4000, height: 2000 });
    expect(ed.doc.canvas).toMatchObject({ width: 4000, height: 2000, projection: 'equirect' });
    expect(ed.history.snapshot().labels.length).toBe(before + 1);
    expect(ed.history.snapshot().labels.at(-1)).toBe(GLOBE_READY_LABEL);

    // The land moved with the map (504 px = 252 land mask px at 1:2); the padding is ocean.
    const land = ed.raster.get('land')!;
    expect(land.sample(504 + 2, 2)).toBe(255);
    expect(land.sample(2, 2)).toBe(0);

    // The padding is unexplored, the old map is not.
    expect(findUnexploredLayer(ed.doc)).toBeTruthy();
    const un = ed.raster.get(UNEXPLORED_LAYER_ID)!;
    expect(un.scale).toBe(0.25);
    expect(un.sample(10, 1000)).toBe(255);
    expect(un.sample(4000 - 10, 1000)).toBe(255);
    expect(un.sample(2000, 1000)).toBe(0);
    expect(un.sample(510, 10)).toBe(0);
    expect(out.markedPx).toBe(126 * 500 + 124 * 500);

    // One undo puts everything back.
    await ed.undo();
    expect(ed.doc.canvas.width).toBe(3000);
    expect(ed.doc.canvas.projection).toBeUndefined();
    expect(ed.raster.get(UNEXPLORED_LAYER_ID)?.tileCount ?? 0).toBe(0);
    expect(ed.raster.get('land')!.sample(2, 2)).toBe(255);
    await ed.redo();
    expect(ed.doc.canvas).toMatchObject({ width: 4000, projection: 'equirect' });
    expect(ed.raster.get(UNEXPLORED_LAYER_ID)!.sample(10, 1000)).toBe(255);
  });

  it('without markUnexplored the padding is just ocean', async () => {
    const ed = await open(createDocument({ mode: 'atlas', width: 1000, height: 2000 }));
    const out = await applyGlobeReady(ed, { position: 'w', markUnexplored: false });
    expect(out).toMatchObject({ action: 'padded', width: 4000, height: 2000, markedPx: 0 });
    expect(ed.raster.get(UNEXPLORED_LAYER_ID)?.tileCount ?? 0).toBe(0);
  });

  it('an already 2:1 map just flips the projection (one step); a globe map is left alone', async () => {
    const ed = await open(createDocument({ mode: 'atlas', width: 2048, height: 1024 }));
    const out = await applyGlobeReady(ed, {});
    expect(out.action).toBe('flipped');
    expect(ed.doc.canvas).toMatchObject({ width: 2048, height: 1024, projection: 'equirect' });
    expect(ed.history.snapshot().labels).toEqual([GLOBE_READY_LABEL]);
    expect((await applyGlobeReady(ed, {})).action).toBe('unchanged');
    await ed.undo();
    expect(ed.doc.canvas.projection).toBeUndefined();
  });

  it('battlemaps are refused', async () => {
    const ed = await open(createDocument({ mode: 'battlemap', width: 2000, height: 1000 }));
    await expect(applyGlobeReady(ed, {})).rejects.toThrow(/atlas/);
  });
});
