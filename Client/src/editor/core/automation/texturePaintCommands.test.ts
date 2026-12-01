import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { allLayers, createDocument } from '../document/createDocument';
import type { MapProjectDoc } from '../document/types';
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
let floorId: string;

async function open(doc: MapProjectDoc): Promise<Editor> {
  const ed = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(ed);
  return ed;
}

beforeEach(async () => {
  editor = await open(createDocument({ mode: 'battlemap', width: 4096, height: 4096 }));
  floorId = allLayers(editor.doc).find((l) => l.kind === 'texturePaint')!.id;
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
const line = (x0: number, y0: number, x1: number, y1: number, n = 10) => Array.from({ length: n + 1 }, (_, i) => ({ x: x0 + ((x1 - x0) * i) / n, y: y0 + ((y1 - y0) * i) / n }));
const weight = (slot: number, x: number, y: number) => editor.raster.get(slot === 0 ? floorId : `${floorId}~m${slot}`)?.sample(x, y) ?? 0;

describe('texture paint automation commands', () => {
  it('registers every command with a schema', () => {
    const names = registry.schema().map((c) => c.name);
    for (const n of ['material.list', 'splat.getLayer', 'splat.setLayerMaterials', 'splat.removeMaterial', 'splat.moveMaterial', 'splat.paint', 'splat.erase']) expect(names).toContain(n);
  });

  it('material.list lists the 15 generated (Phase 7 added 3 floors) and 6 Wonderdraft materials', async () => {
    const all = (await run('material.list')) as unknown as Array<{ id: string; source: string }>;
    expect(all.filter((m) => m.source === 'generated')).toHaveLength(15);
    expect(all.filter((m) => m.source === 'wonderdraft')).toHaveLength(6);
    const wd = (await run('material.list', { source: 'wonderdraft' })) as unknown as Array<{ id: string }>;
    expect(wd.map((m) => m.id)).toContain('wd:Paper');
  });

  it('validates before running: an unknown option or an empty path runs nothing', async () => {
    await expect(batch([{ name: 'splat.paint', args: { points: [] } }])).rejects.toThrow(/at least 1/);
    await expect(batch([{ name: 'splat.paint', args: { points: [{ x: 1, y: 1 }], colour: 'red' } }])).rejects.toThrow();
  });

  it('splat.paint by material id adds the material and paints it; another material blends over it', async () => {
    const r = await run('splat.paint', { material: 'grass', points: line(500, 500, 2000, 500), size: 400, flow: 1 });
    expect(r.material).toBe('grass');
    const grassSlot = r.slot as number;
    expect(weight(grassSlot, 1000, 500)).toBe(255);
    const s = await run('splat.paint', { material: 'sand', points: line(1000, 300, 1000, 700), size: 300, flow: 1, opacity: 0.6 });
    const sandSlot = s.slot as number;
    const g = weight(grassSlot, 1000, 500);
    const sd = weight(sandSlot, 1000, 500);
    expect(sd).toBeGreaterThan(130);
    expect(g + sd).toBeLessThanOrEqual(255);
    expect(g).toBeLessThan(255);
  });

  it('a batch of paints is ONE undo step (material list change included)', async () => {
    const before = editor.history.snapshot().labels.length;
    const res = await batch([
      { name: 'splat.paint', args: { material: 'lava', points: line(500, 500, 1500, 500), size: 300 } },
      { name: 'splat.paint', args: { material: 'rock', points: line(500, 800, 1500, 800), size: 300 } },
      { name: 'splat.erase', args: { points: line(900, 400, 900, 900), size: 200 } },
    ]);
    expect(res.ok).toBe(true);
    expect(editor.history.snapshot().labels.length).toBe(before + 1);
    await editor.undo();
    expect(editor.history.snapshot().cursor).toBe(before);
    const layer = await run('splat.getLayer');
    expect((layer.slots as Array<{ material: string; tiles: number }>).every((s) => s.tiles === 0)).toBe(true);
    expect((layer.slots as Array<{ material: string }>).map((s) => s.material)).not.toContain('lava');
  });

  // ED3a 4 (Plan/11 UI3): the slot index is also the `~m<i>` store, so these carry the paint.
  it('splat.removeMaterial / splat.moveMaterial renumber the slots, and refuse a bad slot', async () => {
    await run('splat.setLayerMaterials', { materials: ['snow', 'ice', 'lava'] });
    await run('splat.paint', { slot: 2, points: line(500, 500, 900, 500) });
    const lava = weight(2, 700, 500);
    expect(lava).toBeGreaterThan(0);

    const moved = await run('splat.moveMaterial', { from: 2, to: 0 });
    expect((moved.slots as Array<{ material: string }>).map((s) => s.material)).toEqual(['lava', 'snow', 'ice']);
    expect(weight(0, 700, 500)).toBe(lava);

    const removed = await run('splat.removeMaterial', { slot: 0 });
    expect((removed.slots as Array<{ material: string }>).map((s) => s.material)).toEqual(['snow', 'ice']);
    expect(weight(0, 700, 500)).toBe(0);

    await expect(run('splat.removeMaterial', { slot: 5 })).rejects.toThrow(/past the end/);
    await expect(run('splat.moveMaterial', { from: 0, to: 4 })).rejects.toThrow(/slots/);
  });

  it('splat.setLayerMaterials replaces the list; unknown ids and wrong layers are errors', async () => {
    const r = await run('splat.setLayerMaterials', { materials: ['snow', 'ice', 'wd:Paper'] });
    expect((r.slots as Array<{ material: string }>).map((s) => s.material)).toEqual(['snow', 'ice', 'wd:Paper']);
    await expect(run('splat.setLayerMaterials', { materials: ['plasma'] })).rejects.toThrow(/Unknown material/);
    await expect(run('splat.getLayer', { layerId: 'nope' })).rejects.toThrow(/No layer/);
  });

  it('splat.paint refuses a locked layer (an error, so the batch rolls back)', async () => {
    await editor.setLayer(floorId, { locked: true });
    await expect(run('splat.paint', { slot: 0, points: line(500, 500, 900, 500) })).rejects.toThrow(/locked/);
  });

  it('splat.setLayer on a battlemap: scale defaults to 1, target is always "all"', async () => {
    expect(registry.schema().map((c) => c.name)).toContain('splat.setLayer');
    const r = await run('splat.setLayer', { materialScale: 0.5 });
    expect(r).toEqual({ layerId: floorId, target: 'all', materialScale: 0.5 });
    expect(allLayers(editor.doc).find((l) => l.id === floorId)!.params.materialScale).toBe(0.5);
    await expect(run('splat.setLayer', { target: 'land' })).rejects.toThrow(/no land/);
    await expect(run('splat.setLayer', {})).rejects.toThrow(/target and\/or materialScale/);
    await expect(batch([{ name: 'splat.setLayer', args: { materialScale: 99 } }])).rejects.toThrow();
  });

  it('splat.setLayer on an atlas map: target defaults to land, one undo step per call', async () => {
    editor = await open(createDocument({ mode: 'atlas', width: 8192, height: 4096 }));
    await editor.addLayer('texturePaint', undefined, { colour: '#8a7f6e' });
    const id = allLayers(editor.doc).find((l) => l.kind === 'texturePaint')!.id;
    const before = editor.history.snapshot().labels.length;
    const r = await run('splat.setLayer', { layerId: id, target: 'water', materialScale: 0.1 });
    expect(r).toEqual({ layerId: id, target: 'water', materialScale: 0.1 });
    expect(editor.history.snapshot().labels.length).toBe(before + 1);
    await editor.undo();
    const back = allLayers(editor.doc).find((l) => l.id === id)!;
    expect(back.params.target).toBeUndefined();
    expect(back.params.materialScale).toBeUndefined();
    // Defaults for a layer without the params.
    const q = await run('splat.setLayer', { layerId: id, target: 'land' });
    expect(q.materialScale).toBe(0.25);
  });
});
