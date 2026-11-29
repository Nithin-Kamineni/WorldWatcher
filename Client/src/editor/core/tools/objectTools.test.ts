import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { StaticAssetCatalog, testAsset } from '../assets/types';
import { MemorySpillStore } from '../commands/History';
import { allLayers, createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { getObjectGhost } from '../objects/ghost';
import { nextObjectSeed } from '../objects/random';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from './builtinTools';
import { OBJECT_ERASER_ID, objectsUnderEraser } from './objectEraser';
import { STAMP_TOOL_ID, placeStamp, stampAt } from './stampTool';
import { brushForKey } from './terrainTools';
import type { PointerSample } from './types';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let editor: Editor;

const sample = (x: number, y: number, button = 0): PointerSample => ({ x, y, sx: x, sy: y, pressure: 0.5, time: 0, button, shift: false, alt: false, ctrl: false });
const lastLabel = () => {
  const s = editor.history.snapshot();
  return s.labels[s.cursor - 1];
};
const stampsLayers = () => allLayers(editor.doc).filter((l) => l.kind === 'stamps');

beforeEach(async () => {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'atlas', width: 4096, height: 2048 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
  editor.assets = new StaticAssetCatalog([testAsset('pine', { name: 'Pine' }), testAsset('oak', { name: 'Oak' }), testAsset('castle', { name: 'Castle', width: 200, height: 160, anchorY: 0.75 })]);
});

describe('stamp tool', () => {
  it('is deterministic in its seed, and jitter stays inside its ranges', () => {
    editor.palette.set(['pine', 'oak', 'castle']);
    editor.setToolOptions(STAMP_TOOL_ID, { shuffle: 1, jitterRotation: 30, jitterScale: 0.2, randomFlip: 1, scale: 1.5, rotation: 10 });
    const seen = new Set<string>();
    for (let seed = 0; seed < 200; seed++) {
      const o = editor.toolOptions(STAMP_TOOL_ID);
      const a = stampAt(editor, 100, 200, { ...o, seed })!;
      expect(stampAt(editor, 100, 200, { ...o, seed })).toEqual(a);
      seen.add(a.asset);
      const deg = ((a.rot ?? 0) * 180) / Math.PI;
      const rel = ((deg - 10 + 540) % 360) - 180;
      expect(Math.abs(rel)).toBeLessThanOrEqual(30.0001);
      expect(a.scale!).toBeGreaterThanOrEqual(1.5 * 0.8 - 1e-9);
      expect(a.scale!).toBeLessThanOrEqual(1.5 * 1.2 + 1e-9);
    }
    expect(seen).toEqual(new Set(['pine', 'oak', 'castle']));
    // Turning shuffle off doesn't change the rotation / scale the same seed draws.
    const o = editor.toolOptions(STAMP_TOOL_ID);
    const on = stampAt(editor, 0, 0, { ...o, seed: 42 })!;
    const off = stampAt(editor, 0, 0, { ...o, seed: 42, shuffle: 0 })!;
    expect(off.asset).toBe('pine');
    expect(off.rot).toBe(on.rot);
    expect(off.scale).toBe(on.scale);
  });

  it('plain options give a plain object (defaults omitted)', () => {
    editor.palette.set(['pine', 'oak'], 1);
    expect(stampAt(editor, 5, 6)).toEqual({ asset: 'oak', x: 5, y: 6 });
    editor.setToolOptions(STAMP_TOOL_ID, { mirror: 1, rotation: -90, scale: 2 });
    const o = stampAt(editor, 5, 6)!;
    expect(o.flipX).toBe(true);
    expect(o.scale).toBe(2);
    expect(o.rot).toBeCloseTo((270 * Math.PI) / 180);
  });

  it('a click on a map without a stamps layer adds "Symbols", places one stamp as one step, advances the seed', async () => {
    editor.palette.set(['castle']);
    editor.setTool(STAMP_TOOL_ID);
    expect(stampsLayers()).toHaveLength(0);
    editor.pointerDown(sample(300, 400));
    await editor.idle();
    await new Promise((r) => setTimeout(r, 0)); // the click's placement settles after the step
    const [layer] = stampsLayers();
    expect(layer.name).toBe('Symbols');
    expect(editor.activeLayerId).toBe(layer.id);
    const objs = editor.objectsOf(layer.id);
    expect(objs).toHaveLength(1);
    expect(objs[0]).toMatchObject({ asset: 'castle', x: 300, y: 400 });
    expect(lastLabel()).toBe('Place Castle');
    expect(editor.toolOptions(STAMP_TOOL_ID).seed).toBe(nextObjectSeed(1));
    expect(editor.objectIndex.count(layer.id)).toBe(1);
    await editor.undo();
    expect(editor.objectsOf(layer.id)).toHaveLength(0);
    expect(stampsLayers()).toHaveLength(1); // the layer was its own step
  });

  it('refuses with a notice when the palette is empty, and never adds a layer for it', async () => {
    editor.setTool(STAMP_TOOL_ID);
    editor.pointerDown(sample(10, 10));
    await editor.idle();
    expect(editor.notice?.message).toMatch(/asset browser/);
    expect(stampsLayers()).toHaveLength(0);
  });

  it('the ghost previews exactly the next placement and follows option changes', async () => {
    editor.palette.set(['pine', 'oak']);
    editor.setTool(STAMP_TOOL_ID);
    editor.setToolOptions(STAMP_TOOL_ID, { shuffle: 1, jitterRotation: 45 });
    editor.pointerHover(sample(50, 60));
    const g = getObjectGhost(editor);
    const preview = g.compute!();
    expect(preview).toHaveLength(1);
    const placed = await placeStamp(editor, 50, 60);
    expect({ ...placed, id: 'ghost' }).toEqual(preview[0]);
    // Seed advanced: the ghost (recomputed by the renderer) now shows the following stamp.
    expect(g.compute!()[0]).toEqual({ id: 'ghost', ...stampAt(editor, 50, 60) });
    editor.setTool('pan');
    expect(g.compute).toBeNull();
  });

  it('[ ] scale and , . rotate', () => {
    editor.setTool(STAMP_TOOL_ID);
    const key = (k: string) => editor.activeTool!.onKey!(editor, { key: k, shift: false, alt: false, ctrl: false });
    expect(key(']')).toBe(true);
    expect(editor.toolOptions().scale).toBe(1.25);
    key('[');
    expect(editor.toolOptions().scale).toBe(1);
    key('.');
    expect(editor.toolOptions().rotation).toBe(15);
    for (let i = 0; i < 13; i++) key(',');
    expect(editor.toolOptions().rotation).toBe(-180);
    expect(key('x')).toBe(false);
  });
});

describe('object eraser', () => {
  async function setup() {
    const a = await editor.addLayer('stamps', 'A');
    const b = await editor.addLayer('stamps', 'B');
    const put = (layer: string, ids: string[], x0: number) => editor.editObjects(layer, 'seed', { put: ids.map((id, i) => ({ id, asset: 'pine', x: x0 + i * 100, y: 500 })), remove: [] });
    await put(a, ['a0', 'a1', 'a2', 'a3'], 100);
    await put(b, ['b0', 'b1', 'b2', 'b3'], 100);
    await editor.idle();
    return { a, b };
  }

  it('E picks the object eraser on a stamps layer only', async () => {
    expect(brushForKey(editor, 'e')).toBe('landEraser');
    const { a } = await setup();
    editor.setActiveLayer(a);
    expect(brushForKey(editor, 'e')).toBe(OBJECT_ERASER_ID);
    expect(brushForKey(editor, 'b')).not.toBe(OBJECT_ERASER_ID);
  });

  it('a drag erases the active layer only, as one undo step', async () => {
    const { a, b } = await setup();
    editor.setActiveLayer(a);
    editor.setTool(OBJECT_ERASER_ID);
    editor.setToolOptions(OBJECT_ERASER_ID, { size: 60 });
    editor.pointerDown(sample(100, 500));
    editor.pointerMove(sample(200, 500));
    editor.pointerMove(sample(240, 500));
    editor.pointerUp(sample(240, 500));
    await editor.idle();
    expect(editor.objectsOf(a).map((o) => o.id).sort()).toEqual(['a2', 'a3']);
    expect(editor.objectsOf(b)).toHaveLength(4);
    expect(lastLabel()).toBe('Erase objects');
    await editor.undo();
    expect(editor.objectsOf(a).map((o) => o.id).sort()).toEqual(['a0', 'a1', 'a2', 'a3']);
  });

  it('a click on an object body (away from its anchor) erases it', async () => {
    const { a } = await setup();
    // pine is 64x64 anchored bottom-centre: (300, 470) is inside a2's rect, 30 px from its anchor.
    expect(objectsUnderEraser(editor, a, 300, 470, 4)).toEqual(['a2']);
  });

  it('never creates a layer', async () => {
    editor.setTool(OBJECT_ERASER_ID);
    editor.pointerDown(sample(10, 10));
    editor.pointerUp(sample(10, 10));
    await editor.idle();
    expect(stampsLayers()).toHaveLength(0);
  });
});
