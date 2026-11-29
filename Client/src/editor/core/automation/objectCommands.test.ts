import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { StaticAssetCatalog, testAsset } from '../assets/types';
import { MemorySpillStore } from '../commands/History';
import { allLayers, createDocument } from '../document/createDocument';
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

beforeEach(async () => {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'battlemap', width: 4096, height: 4096 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
  editor.assets = new StaticAssetCatalog([testAsset('pine', { name: 'Pine' }), testAsset('rock', { name: 'Rock' })]);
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
const stampsLayers = () => allLayers(editor.doc).filter((l) => l.kind === 'stamps');

describe('object automation commands', () => {
  it('registers every command with a schema, and validates before running', async () => {
    const names = registry.schema().map((c) => c.name);
    for (const n of ['stamp.place', 'objects.list', 'objects.erase', 'objects.layer.add']) expect(names).toContain(n);
    await expect(batch([{ name: 'stamp.place', args: { asset: 'pine', x: 1 } }])).rejects.toThrow(/y/);
    await expect(batch([{ name: 'objects.list', args: { limit: 0 } }])).rejects.toThrow();
  });

  it('stamp.place adds "Symbols" on first use, stores rotation in radians, one step per place', async () => {
    const a = await run('stamp.place', { asset: 'pine', x: 100, y: 200, rotation: 90, scale: 2, flipX: true });
    expect(stampsLayers().map((l) => l.name)).toEqual(['Symbols']);
    expect(a.layerId).toBe(stampsLayers()[0].id);
    const [o] = editor.objectsOf(a.layerId as string);
    expect(o).toMatchObject({ id: a.id, asset: 'pine', x: 100, y: 200, scale: 2, flipX: true });
    expect(o.rot).toBeCloseTo(Math.PI / 2);
    // New battlemap stamps layers carry the default drop shadow.
    expect(stampsLayers()[0].params.shadow).toBeTruthy();
    await run('stamp.place', { asset: 'rock', x: 300, y: 200 });
    expect(editor.objectsOf(a.layerId as string)).toHaveLength(2);
    await editor.undo();
    expect(editor.objectsOf(a.layerId as string)).toHaveLength(1);
    await expect(run('stamp.place', { asset: 'nope', x: 0, y: 0 })).rejects.toThrow(/Unknown asset/);
  });

  it('objects.list filters by bbox and reports degrees', async () => {
    const { layerId } = (await run('objects.layer.add', { name: 'Trees' })) as { layerId: string };
    for (let i = 0; i < 10; i++) await run('stamp.place', { asset: 'pine', x: 100 + i * 200, y: 500, rotation: 45, layer: layerId });
    const all = await run('objects.list', {});
    expect(all).toMatchObject({ layerId, total: 10, returned: 10 });
    expect((all.objects as Array<{ rotation: number }>)[0].rotation).toBeCloseTo(45);
    const some = await run('objects.list', { bbox: { x: 0, y: 0, width: 520, height: 600 }, limit: 2 });
    expect(some.total).toBe(3);
    expect(some.returned).toBe(2);
  });

  it('objects.erase by ids and by circle, on one layer only, one step', async () => {
    const { layerId: a } = (await run('objects.layer.add', { name: 'A' })) as { layerId: string };
    const { layerId: b } = (await run('objects.layer.add', { name: 'B' })) as { layerId: string };
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await run('stamp.place', { asset: 'pine', x: 100 + i * 100, y: 300, layer: a })).id as string);
    for (let i = 0; i < 5; i++) await run('stamp.place', { asset: 'pine', x: 100 + i * 100, y: 300, layer: b });
    const r = await run('objects.erase', { layer: a, ids: [ids[4], 'missing'], circle: { x: 100, y: 300, r: 120 } });
    expect(r).toEqual({ erased: 3, remaining: 2 });
    expect(editor.objectsOf(b)).toHaveLength(5);
    await editor.undo();
    expect(editor.objectsOf(a)).toHaveLength(5);
    await expect(run('objects.erase', { layer: a })).rejects.toThrow(/ids/);
    await expect(run('objects.erase', { layer: 'land', ids: ['x'] })).rejects.toThrow();
  });

  it('a refused edit (locked layer) fails the batch', async () => {
    const { layerId } = (await run('objects.layer.add', {})) as { layerId: string };
    await editor.setLayer(layerId, { locked: true });
    await expect(run('stamp.place', { asset: 'pine', x: 1, y: 1, layer: layerId })).rejects.toThrow(/locked/);
  });
});
