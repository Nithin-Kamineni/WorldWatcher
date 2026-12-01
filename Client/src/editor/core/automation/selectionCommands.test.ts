import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { StaticAssetCatalog, testAsset } from '../assets/types';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import type { PlacedObject } from '../document/objects';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { createAutomationRegistry, type AutomationHost } from './index';
import type { CommandRegistry } from './registry';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let editor: Editor;
let registry: CommandRegistry;
let host: AutomationHost;
let layer: string;

beforeEach(async () => {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'atlas', width: 4096, height: 4096 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
  editor.assets = new StaticAssetCatalog([testAsset('tree'), testAsset('flag', { customColours: 3 })]);
  layer = await editor.addLayer('stamps');
  // 1,000 trees on a 40 px lattice (centres at y - 32).
  const put: PlacedObject[] = [];
  for (let i = 0; i < 1000; i++) put.push({ id: `t${i}`, asset: 'tree', x: 100 + (i % 40) * 40, y: 100 + Math.floor(i / 40) * 40 });
  put.push({ id: 'flag', asset: 'flag', x: 3000, y: 3000 });
  await editor.editObjects(layer, 'Place 1001 objects', { put, remove: [] });
  registry = createAutomationRegistry();
  host = {
    editor: () => editor,
    viewSize: () => ({ width: 800, height: 600 }),
    listProjects: async () => [],
    createProject: async () => {
      throw new Error('n/a');
    },
    openProject: async () => editor,
    navigate: async () => ({ path: '/' }),
    exportProject: async () => {
      throw new Error('n/a');
    },
  };
});

const batch = (commands: Array<{ name: string; args?: unknown }>) => registry.runBatch(host, commands);
const run = async (name: string, args: unknown = {}) => {
  const res = await batch([{ name, args }]);
  if (!res.ok) throw new Error(res.error);
  return res.results[0].result as Record<string, unknown>;
};
const labels = () => {
  const h = editor.history.snapshot();
  return h.labels.slice(0, h.cursor);
};
const obj = (id: string) => editor.objectIndex.get(layer, id)!;

describe('selection commands', () => {
  it('registers exactly the documented names', () => {
    for (const n of ['select.set', 'select.get', 'select.clear', 'transform.apply', 'objects.align', 'objects.distribute', 'objects.order', 'objects.group', 'objects.ungroup', 'objects.style', 'objects.delete', 'objects.duplicate'])
      expect(registry.has(n)).toBe(true);
  });

  it('select 100 by bbox, rotate them, undo: one step each way (the Phase 4 flow)', async () => {
    // Rows 0..9 x columns 0..9: x 100..460, y 100..460.
    const sel = await run('select.set', { bbox: { x: 80, y: 40, width: 400, height: 400 } });
    expect(sel.count).toBe(100);
    expect(sel.layerId).toBe(layer);
    const before = obj('t0');
    const steps = labels().length;
    const res = await run('transform.apply', { rotate: 90 });
    expect(res.changed).toBe(true);
    expect(labels().length).toBe(steps + 1);
    expect(labels().at(-1)).toMatch(/Rotate 100 objects/);
    expect(obj('t0').rot).toBeCloseTo(Math.PI / 2, 9);
    expect(obj('t999').rot).toBeUndefined();
    await editor.undo();
    expect(obj('t0')).toEqual(before);
  });

  it('select by ids / polygon / all, modes, get and clear', async () => {
    expect((await run('select.set', { ids: ['t0', 't1'] })).count).toBe(2);
    expect((await run('select.set', { ids: ['t2'], mode: 'add' })).count).toBe(3);
    expect((await run('select.set', { ids: ['t0'], mode: 'subtract' })).count).toBe(2);
    expect((await run('select.set', { polygon: [{ x: 80, y: 40 }, { x: 190, y: 40 }, { x: 190, y: 90 }, { x: 80, y: 90 }] })).count).toBe(3);
    expect((await run('select.set', { all: true })).count).toBe(1001);
    expect((await run('select.get')).count).toBe(1001);
    expect((await run('select.clear')).count).toBe(0);
    const bad = await batch([{ name: 'select.set', args: { ids: ['nope'] } }]);
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/No such object/);
    const two = await batch([{ name: 'select.set', args: { ids: ['t0'], all: true } }]);
    expect(two.ok).toBe(false);
  });

  it('commands without a selection fail clearly', async () => {
    const res = await batch([{ name: 'transform.apply', args: { dx: 5 } }]);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Nothing is selected/);
  });

  it('align, distribute, order, group, ungroup', async () => {
    await run('select.set', { ids: ['t0', 't41', 't82'] });
    await run('objects.align', { mode: 'left' });
    expect([obj('t0').x, obj('t41').x, obj('t82').x]).toEqual([100, 100, 100]);
    await run('objects.align', { mode: 'right', to: 'canvas' });
    expect(obj('t0').x).toBe(4096 - 32);
    await run('select.set', { ids: ['t5', 't6', 't8'] });
    await run('objects.distribute', { axis: 'horizontal' });
    expect(obj('t6').x).toBe(360);
    await run('objects.order', { mode: 'front' });
    expect(obj('t5').z).toBe(1);
    const g = await run('objects.group');
    expect(typeof g.group).toBe('string');
    expect(obj('t6').group).toBe(g.group);
    await run('objects.ungroup');
    expect(obj('t6').group).toBeUndefined();
  });

  it('style: custom colours, hsv, tint, outline, shadow (inherit / off / custom)', async () => {
    await run('select.set', { ids: ['flag'] });
    await run('objects.style', { colours: ['#ff0000', null, '#0000ff'], hsv: { h: 20, s: 1.1, v: 0.9 }, tint: { colour: '#336699', amount: 0.4 }, outline: { width: 2, colour: '#000000' }, shadow: null });
    expect(obj('flag')).toMatchObject({ colours: ['#ff0000', null, '#0000ff'], hsv: { h: 20, s: 1.1, v: 0.9 }, tint: { colour: '#336699', amount: 0.4 }, outline: { width: 2, colour: '#000000' }, shadow: null });
    await run('objects.style', { shadow: { dx: 3, dy: 4, blur: 5, opacity: 0.5 } });
    expect(obj('flag').shadow).toEqual({ dx: 3, dy: 4, blur: 5, opacity: 0.5 });
    await run('objects.style', { shadow: 'inherit', colour: { slot: 0, value: null }, hsv: null });
    expect('shadow' in obj('flag')).toBe(false);
    expect(obj('flag').colours).toEqual([null, null, '#0000ff']);
    expect(obj('flag').hsv).toBeUndefined();
    const bad = await batch([{ name: 'objects.style', args: { shadow: 'off' } }]);
    expect(bad.ok).toBe(false);
  });

  it('duplicate selects the copies; delete removes them; a batch is one undo step', async () => {
    await run('select.set', { ids: ['t0', 't1'] });
    const d = await run('objects.duplicate', { dx: 5, dy: 0 });
    expect((d.ids as string[]).length).toBe(2);
    expect(d.count).toBe(2);
    expect(editor.objectsOf(layer)).toHaveLength(1003);
    expect((await run('objects.delete')).deleted).toBe(2);
    expect(editor.objectsOf(layer)).toHaveLength(1001);
    const steps = labels().length;
    const res = await batch([
      { name: 'select.set', args: { ids: ['t5'] } },
      { name: 'transform.apply', args: { dx: 10 } },
      { name: 'transform.apply', args: { scale: 2 } },
    ]);
    expect(res.ok).toBe(true);
    expect(labels().length).toBe(steps + 1);
    await editor.undo();
    expect(obj('t5')).toEqual({ id: 't5', asset: 'tree', x: 300, y: 100 });
  });

  it('a locked layer rolls the batch back', async () => {
    await run('select.set', { ids: ['t0'] });
    await editor.setLayer(layer, { locked: true });
    const res = await batch([{ name: 'transform.apply', args: { dx: 10 } }]);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/locked/);
  });
});

describe('selection across layers (Plan/11 UI4, D11)', () => {
  let other: string;

  beforeEach(async () => {
    other = await editor.addLayer('stamps');
    await editor.editObjects(other, 'Place 2', { put: [{ id: 'x1', asset: 'tree', x: 140, y: 140 }, { id: 'x2', asset: 'tree', x: 3400, y: 3400 }], remove: [] });
  });

  it('allLayers selects over every stamps layer and reports the split', async () => {
    const sel = await run('select.set', { allLayers: true, bbox: { x: 80, y: 40, width: 400, height: 400 } });
    const layers = sel.layers as Array<{ layerId: string; count: number }>;
    expect(layers.map((l) => l.layerId).sort()).toEqual([layer, other].sort());
    expect(layers.find((l) => l.layerId === other)!.count).toBe(1);
    expect(sel.count).toBe(layers.reduce((n, l) => n + l.count, 0));
  });

  it('ids may name objects on any layer with allLayers, and one missing id is an error', async () => {
    const sel = await run('select.set', { allLayers: true, ids: ['t0', 'x1'] });
    expect(sel.count).toBe(2);
    expect((sel.layers as unknown[]).length).toBe(2);
    const bad = await batch([{ name: 'select.set', args: { allLayers: true, ids: ['t0', 'nope'] } }]);
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/No such object/);
  });

  it('layerId and allLayers together are refused', async () => {
    const res = await batch([{ name: 'select.set', args: { layerId: layer, allLayers: true, all: true } }]);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/not both/);
  });

  it('a cross-layer transform is ONE undo step', async () => {
    await run('select.set', { allLayers: true, ids: ['t0', 'x1'] });
    const before = labels().length;
    const res = await run('transform.apply', { dx: 25 });
    expect(res.changed).toBe(true);
    expect(labels().length).toBe(before + 1);
    expect(labels().at(-1)).toBe('Move 2 objects (via automation)');
    expect(obj('t0').x).toBe(125);
    expect(editor.objectIndex.get(other, 'x1')!.x).toBe(165);
    await editor.undo();
    expect(obj('t0').x).toBe(100);
    expect(editor.objectIndex.get(other, 'x1')!.x).toBe(140);
  });

  it('without allLayers it still means one layer', async () => {
    const sel = await run('select.set', { all: true });
    expect((sel.layers as unknown[]).length).toBe(1);
  });
});
