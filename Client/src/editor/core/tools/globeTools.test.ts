/** Plan/10 GLB-S3: the tools Session 3 brought onto the globe, driven through the editor's pointer
 * path the way the globe's projector feeds them (image px): scatter (the spherical-cap region
 * across the seam), lake (stretched by latitude, copied across the seam), the legacy R8 brush,
 * bucket fill and area fill flooding across the seam, raise coast. Each is ONE undo step. */
import { beforeEach, describe, expect, it } from 'vitest';
import { sphereDistance } from '../../../engine/sphereCap';
import { StaticAssetCatalog, testAsset } from '../assets/types';
import { MemorySpillStore } from '../commands/History';
import { allLayers, createDocument } from '../document/createDocument';
import { Editor, type ProjectApi } from '../Editor';
import { hideGlobe, showGlobe } from '../globe/globeState';
import { MemoryJournalStore } from '../io/journal';
import { ensureStampsLayer } from '../objects/stampsLayer';
import { hashObjects } from '../scatter/placement';
import { setLakeRunner } from '../procgen/applyLake';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from './builtinTools';
import { lakeParamsAt } from './freshwaterTools';
import type { PointerSample } from './types';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

const W = 4096;
const H = 2048;
const rowAt = (lat: number) => ((90 - lat) / 180) * H;
const s = (x: number, y: number, extra: Partial<PointerSample> = {}): PointerSample => ({ x, y, sx: 0, sy: 0, pressure: 1, pointerType: 'mouse', time: 0, button: 0, shift: false, alt: false, ctrl: false, ...extra });

async function openGlobe(projection: 'equirect' | null = 'equirect'): Promise<Editor> {
  const editor = await Editor.open(
    { id: 'g', name: 'Globe', revision: 1, document: createDocument({ mode: 'atlas', width: W, height: H, ...(projection ? { projection } : {}) }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
  editor.assets = new StaticAssetCatalog([testAsset('pine', { name: 'Pine', width: 32, height: 32 }), testAsset('oak', { name: 'Oak', width: 32, height: 32 })]);
  return editor;
}

const steps = (editor: Editor) => editor.history.snapshot().labels.slice(0, editor.history.snapshot().cursor);
const layerOf = (editor: Editor, kind: string) => allLayers(editor.doc).find((l) => l.kind === kind)!;
const objectsOn = (editor: Editor, layerId: string) => editor.doc.objects[layerId] ?? [];

/** Land everywhere x is in [x0, x1) (x1 may pass W: wraps), rows [y0, y1). Not an undo step. */
function landBand(editor: Editor, x0: number, x1: number, y0: number, y1: number) {
  const st = editor.rasterFor(layerOf(editor, 'land').id);
  const sc = st.scale;
  for (const [a, b] of x1 > W ? [[x0, W], [0, x1 - W]] : [[x0, x1]]) {
    const mx = Math.floor(a * sc);
    const w = Math.ceil(b * sc) - mx;
    const my = Math.floor(y0 * sc);
    const h = Math.ceil(y1 * sc) - my;
    st.writeRegion(mx, my, w, h, new Uint8Array(w * h).fill(255), 'max');
  }
}

beforeEach(() => setLakeRunner(null)); // node: lakes on the main thread

describe('scatter on the globe (GLB-S3)', () => {
  async function sprayAt(editor: Editor, x: number, y: number) {
    const layerId = await ensureStampsLayer(editor);
    editor.setActiveLayer(layerId);
    editor.palette.set(['pine', 'oak']);
    showGlobe(editor, { width: 800, height: 600 });
    editor.setTool('scatter');
    editor.setToolOptions('scatter', { size: 240, spray: 1, rate: 4, seed: 12, spacing: 0.5, avoid: 1 });
    editor.pointerDown(s(x, y));
    editor.pointerUp(s(x, y));
    await editor.idle();
    return layerId;
  }

  it('a dab at 70° N by the seam scatters inside the spherical cap, on both edges, as one step', async () => {
    const editor = await openGlobe();
    const y = rowAt(70);
    const layerId = await sprayAt(editor, 30, y);
    const objs = objectsOn(editor, layerId);
    expect(objs.length).toBeGreaterThan(20);
    for (const o of objs) expect(sphereDistance(30, y, o.x, o.y, W, H)).toBeLessThanOrEqual(120 + 1e-6);
    expect(objs.some((o) => o.x < 200)).toBe(true);
    expect(objs.some((o) => o.x > W - 200)).toBe(true); // across the seam
    // Wider than the brush in image px: the cap is ~1 / cos 70° = 2.9x as wide as tall.
    const xs = objs.map((o) => (o.x > W / 2 ? o.x - W : o.x));
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(2 * 120 * 2);
    expect(steps(editor).filter((l) => l.startsWith('Scatter '))).toHaveLength(1);
    expect(steps(editor).at(-1)).toMatch(/^Scatter /);
    // Deterministic: a fresh editor with the same options places the same objects (ids too).
    const again = await openGlobe();
    const l2 = await sprayAt(again, 30, y);
    expect(hashObjects(objectsOn(again, l2))).toBe(hashObjects(objs));
    // One undo removes both edges.
    await editor.undo();
    expect(objectsOn(editor, layerId)).toHaveLength(0);
  });

  it('the scatter eraser on the globe takes what is inside the cap, across the seam', async () => {
    const editor = await openGlobe();
    const y = rowAt(60);
    const layerId = await sprayAt(editor, 10, y);
    const before = objectsOn(editor, layerId).length;
    editor.pointerDown(s(10, y, { alt: true }));
    editor.pointerUp(s(10, y, { alt: true }));
    await editor.idle();
    expect(before).toBeGreaterThan(10);
    expect(objectsOn(editor, layerId)).toHaveLength(0);
  });
});

describe('lake on the globe (GLB-S3)', () => {
  it('is stretched by latitude on the globe only, copied across the seam, one step', async () => {
    const editor = await openGlobe();
    editor.setToolOptions('lake', { size: 200, roughness: 0, detail: 0, seed: 3 });
    const y = rowAt(60);
    expect(lakeParamsAt(editor, 50, y).stretchX).toBeUndefined(); // flat view: the flat lake
    showGlobe(editor, { width: 800, height: 600 });
    expect(lakeParamsAt(editor, 50, y).stretchX).toBeCloseTo(2, 2);
    editor.setTool('lake');
    editor.pointerDown(s(50, y));
    editor.pointerUp(s(50, y));
    await editor.idle();
    await new Promise((r) => setTimeout(r, 0));
    await editor.idle();
    const fw = editor.rasterFor(layerOf(editor, 'freshwater').id);
    expect(fw.sample(50, y)).toBe(255);
    expect(fw.sample(50 + 160, y)).toBe(255); // 100 px radius x 2 east-west
    expect(fw.sample(50, y + 130)).toBe(0); // but only 100 px north-south
    expect(fw.sample(W - 100, y)).toBe(255); // the copy across the seam
    expect(fw.sample(W / 2, y)).toBe(0);
    expect(steps(editor)).toEqual(['Add lake']);
    hideGlobe(editor);
  });
});

describe('legacy R8 brush, bucket fill and area fill on the globe (GLB-S3)', () => {
  it('the legacy brush on an R8 paint layer paints both edges of the seam as one step', async () => {
    const editor = await openGlobe();
    const id = await editor.addLayer('colourPaint', 'Old paint'); // no params.format: the R8 mask
    editor.setActiveLayer(id);
    showGlobe(editor, { width: 800, height: 600 });
    editor.setTool('brush');
    editor.setToolOptions('brush', { size: 160, hardness: 0.9, strength: 1 });
    editor.pointerDown(s(W - 20, H / 2));
    editor.pointerUp(s(W - 20, H / 2));
    await editor.idle();
    const st = editor.rasterFor(id);
    expect(st.channels).toBe(1);
    expect(st.sample(W - 20, H / 2)).toBe(255);
    expect(st.sample(40, H / 2)).toBe(255);
    expect(st.sample(W / 2, H / 2)).toBe(0);
    expect(steps(editor).at(-1)).toBe('Paint Old paint');
  });

  it('a bucket fill of the island under the click floods across the seam (and not on a flat map)', async () => {
    for (const projection of ['equirect', null] as const) {
      const editor = await openGlobe(projection);
      landBand(editor, W - 300, W + 300, 800, 1200);
      if (projection) showGlobe(editor, { width: 800, height: 600 });
      editor.setTool('colourFill');
      editor.setToolOptions('colourFill', { mode: 0, strength: 1, tolerance: 0.1 }); // region
      editor.pointerDown(s(100, 1000));
      editor.pointerUp(s(100, 1000));
      await editor.idle();
      await new Promise((r) => setTimeout(r, 0));
      await editor.idle();
      const st = editor.rasterFor(allLayers(editor.doc).find((l) => l.kind === 'colourPaint')!.id);
      const alpha = (x: number, y: number) => {
        const sc = st.scale;
        const out = st.readRegion(Math.floor(x * sc), Math.floor(y * sc), 1, 1);
        return out[3];
      };
      expect(alpha(100, 1000), String(projection)).toBe(255);
      expect(alpha(W - 100, 1000), String(projection)).toBe(projection ? 255 : 0);
      expect(alpha(W / 2, 1000)).toBe(0); // the sea is the other side
    }
  });

  it('area fill: a lasso dragged across the seam on the globe fills both edges, one step', async () => {
    const editor = await openGlobe();
    const layerId = await ensureStampsLayer(editor);
    editor.setActiveLayer(layerId);
    editor.palette.set(['pine']);
    showGlobe(editor, { width: 800, height: 600 });
    editor.setTool('areaFill');
    editor.setToolOptions('areaFill', { seed: 4, spacing: 0.5, density: 1, clip: 0, avoid: 1 });
    // As the projector hands them back: x wrapped into [0, W) on each side of the seam.
    const pts = [
      [W - 200, 900],
      [W - 60, 900],
      [60, 900],
      [200, 900],
      [200, 1100],
      [60, 1100],
      [W - 60, 1100],
      [W - 200, 1100],
    ];
    editor.pointerDown(s(pts[0][0], pts[0][1], { sx: 0, sy: 0 }));
    pts.slice(1).forEach(([x, y], i) => editor.pointerMove(s(x, y, { sx: 10 * (i + 1), sy: 0 })));
    editor.pointerUp(s(W - 200, 900, { sx: 100, sy: 0 }));
    for (let i = 0; i < 20 && !objectsOn(editor, layerId).length; i++) {
      await new Promise((r) => setTimeout(r, 5));
      await editor.idle();
    }
    const objs = objectsOn(editor, layerId);
    expect(objs.length).toBeGreaterThan(20);
    expect(objs.some((o) => o.x < 200)).toBe(true);
    expect(objs.some((o) => o.x > W - 200)).toBe(true);
    expect(objs.every((o) => o.x <= 201 || o.x >= W - 201)).toBe(true); // never across the map
    expect(steps(editor)).toHaveLength(1);
  });

  it('raise coast on the globe (spherical cap + stretched neighbourhood) is one step and moves the coast', async () => {
    const editor = await openGlobe();
    const y = rowAt(60);
    landBand(editor, 1000, 1400, y - 200, y + 200);
    const land = editor.rasterFor(layerOf(editor, 'land').id);
    const before = land.checksum();
    showGlobe(editor, { width: 800, height: 600 });
    editor.setTool('raiseCoast');
    editor.setToolOptions('raiseCoast', { size: 160, hardness: 0.6, strength: 1, roughness: 0 });
    editor.pointerDown(s(1400, y));
    editor.pointerUp(s(1400, y));
    await editor.idle();
    expect(land.checksum()).not.toBe(before);
    expect(land.sample(1402, y)).toBeGreaterThan(128);
    expect(steps(editor)).toEqual(['Raise coast']);
  });
});
