import { describe, expect, it } from 'vitest';
import { createDocument } from '../document/createDocument';
import { allLayers } from '../document/createDocument';
import { DEFAULT_EXPORT, availablePresets, chunkOrigin, clampRegion, exportChunks, exportFileName, exportLayerTree, formatBytes, hiddenFromIncluded, isProjectRender, needsExperimental, outputSize } from './exportPlan';

const canvas = { width: 8192, height: 4096 };

describe('export plan', () => {
  it('clamps regions onto the canvas and treats the whole canvas as no region', () => {
    expect(clampRegion(null, canvas)).toBeNull();
    expect(clampRegion({ x: -10, y: -10, width: 9000, height: 9000 }, canvas)).toBeNull();
    expect(clampRegion({ x: 100.4, y: 50.6, width: 200.2, height: 100 }, canvas)).toEqual({ x: 100, y: 50, width: 201, height: 101 });
    // A rectangle drawn right-to-left.
    expect(clampRegion({ x: 300, y: 200, width: -100, height: -50 }, canvas)).toEqual({ x: 200, y: 150, width: 100, height: 50 });
    // A zero-area region becomes 1 px, never 0.
    expect(clampRegion({ x: 10, y: 10, width: 0, height: 0 }, canvas)).toEqual({ x: 10, y: 10, width: 1, height: 1 });
  });

  it('sizes presets on the long edge, capped at 2x and at 8K without the switch', () => {
    expect(outputSize(canvas, null, 'native')).toMatchObject({ width: 8192, height: 4096, scale: 1 });
    expect(outputSize(canvas, null, '2k')).toMatchObject({ width: 2048, height: 1024, scale: 0.25 });
    // 16K without the switch falls back to 8K; with it, an 8K map renders at 2x.
    expect(outputSize(canvas, null, '16k')).toMatchObject({ width: 8192, height: 4096 });
    const big = outputSize(canvas, null, '16k', true);
    expect(big).toMatchObject({ width: 16384, height: 8192, scale: 2 });
    expect(needsExperimental(big)).toBe(true);
    // A small region at 8K: never more than 2x.
    expect(outputSize(canvas, { x: 0, y: 0, width: 1000, height: 500 }, '8k')).toMatchObject({ width: 2000, height: 1000, scale: 2 });
  });

  it('offers only presets that are a real size for the source', () => {
    expect(availablePresets(canvas, null)).toEqual(['native', '1k', '2k', '4k', '8k', '16k']);
    expect(availablePresets({ width: 2048, height: 1024 }, null)).toEqual(['native', '1k', '2k', '4k']);
  });

  it('chunks row-major, and offsets each chunk by the scaled region origin', () => {
    const c = exportChunks(5000, 3000, 2048);
    expect(c.length).toBe(6);
    expect(c[2]).toEqual({ cx: 2, cy: 0, x: 4096, y: 0, w: 904, h: 2048 });
    expect(c[5]).toEqual({ cx: 2, cy: 1, x: 4096, y: 2048, w: 904, h: 952 });
    const o = outputSize(canvas, { x: 1000, y: 500, width: 2048, height: 1024 }, '1k');
    expect(o.scale).toBe(0.5);
    expect(chunkOrigin(o, { x: 0, y: 0 })).toEqual({ x: 500, y: 250 });
  });

  it('only a whole-map native PNG of every layer is the project render', () => {
    const doc = createDocument({ mode: 'atlas', width: 2048, height: 1024 });
    expect(isProjectRender(DEFAULT_EXPORT, doc)).toBe(true);
    expect(isProjectRender({ ...DEFAULT_EXPORT, format: 'jpeg' }, doc)).toBe(false);
    expect(isProjectRender({ ...DEFAULT_EXPORT, region: { x: 0, y: 0, width: 10, height: 10 } }, doc)).toBe(false);
    expect(isProjectRender({ ...DEFAULT_EXPORT, hiddenLayers: ['x'] }, doc)).toBe(false);
    expect(isProjectRender(DEFAULT_EXPORT, doc, ['Icon by Lorc'])).toBe(false);
  });

  it('builds the layer tree and the hidden set from what is ticked', () => {
    const doc = createDocument({ mode: 'atlas', width: 2048, height: 1024 });
    const tree = exportLayerTree(doc);
    const ids = tree.flatMap((g) => g.layers.map((l) => l.id));
    expect(ids.length).toBeGreaterThan(0);
    expect(tree.every((g) => g.layers.every((l) => !['walls', 'lights', 'pins'].includes(l.kind)))).toBe(true);
    const hidden = hiddenFromIncluded(doc, ids.slice(1));
    expect(hidden).toContain(ids[0]);
    expect(hidden.length).toBe(allLayers(doc).length - ids.length + 1);
  });

  it('names files and sizes', () => {
    expect(exportFileName('Sword: Coast', { format: 'jpeg', region: null })).toBe('Sword  Coast.jpg');
    expect(exportFileName('', { format: 'png', region: { x: 0, y: 0, width: 1, height: 1 } })).toBe('map (region).png');
    expect(formatBytes(3 * 1024 ** 3)).toBe('3.0 GB');
    expect(formatBytes(5 * 1024 ** 2)).toBe('5 MB');
  });
});
