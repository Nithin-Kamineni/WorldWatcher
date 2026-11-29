import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { FRESHWATER_LAYER_ID, ensureFreshwaterLayer, findFreshwaterLayer } from '../document/freshwater';
import { migrate } from '../document/migrate';
import type { MapProjectDoc } from '../document/types';
import { MemoryJournalStore } from '../io/journal';
import { setLakeRunner } from '../procgen/applyLake';
import { syncCodec } from '../raster/codec';
import { resolveLook } from '../theme';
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

async function open(doc: MapProjectDoc): Promise<Editor> {
  const ed = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(ed);
  return ed;
}

/** A pre-Phase-3 atlas document: no freshwater layer. */
function oldDoc(): MapProjectDoc {
  const doc = createDocument({ mode: 'atlas', width: 4096, height: 2048 });
  return { ...doc, groups: doc.groups.map((g) => ({ ...g, layers: g.layers.filter((l) => l.kind !== 'freshwater') })) };
}

beforeEach(async () => {
  setLakeRunner(null); // node: the sync path (the worker path is pinned by lake.test's lakeJob test)
  editor = await open(createDocument({ mode: 'atlas', width: 4096, height: 2048 }));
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
const fresh = () => editor.raster.get(FRESHWATER_LAYER_ID);
const line = (x0: number, y0: number, x1: number, y1: number, n = 10) => Array.from({ length: n + 1 }, (_, i) => ({ x: x0 + ((x1 - x0) * i) / n, y: y0 + ((y1 - y0) * i) / n }));

describe('freshwater layer', () => {
  it('new atlas maps have it (water group, fixed id); battlemaps do not; migrate keeps it', () => {
    const doc = createDocument({ mode: 'atlas', width: 4096, height: 2048 });
    expect(doc.groups.find((g) => g.id === 'water')!.layers.map((l) => [l.id, l.kind])).toEqual([[FRESHWATER_LAYER_ID, 'freshwater']]);
    expect(findFreshwaterLayer(createDocument({ mode: 'battlemap', width: 2048, height: 2048 }))).toBeUndefined();
    expect(migrate(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
    // A stray id or duplicate is normalised to the one fixed layer.
    const odd = migrate({ ...doc, groups: [{ id: 'water', layers: [{ id: 'x', kind: 'freshwater' }, { id: 'y', kind: 'freshwater' }] }] });
    expect(odd.groups.flatMap((g) => g.layers).filter((l) => l.kind === 'freshwater').map((l) => l.id)).toEqual([FRESHWATER_LAYER_ID]);
  });

  it('the land layer stays the default active layer', () => {
    expect(editor.activeLayerId).toBe('land');
  });

  it('ensureFreshwaterLayer adds it to an older map once, outside history, and it cannot be deleted', async () => {
    editor = await open(oldDoc());
    expect(findFreshwaterLayer(editor.doc)).toBeUndefined();
    expect(await ensureFreshwaterLayer(editor)).toBe(FRESHWATER_LAYER_ID);
    expect(await ensureFreshwaterLayer(editor)).toBe(FRESHWATER_LAYER_ID);
    expect(editor.doc.groups.flatMap((g) => g.layers).filter((l) => l.kind === 'freshwater')).toHaveLength(1);
    expect(editor.history.canUndo).toBe(false);
    await editor.deleteLayer(FRESHWATER_LAYER_ID);
    expect(findFreshwaterLayer(editor.doc)).toBeDefined();
    await expect(editor.addLayer('freshwater')).rejects.toThrow(/exactly one/);
  });

  it('themes carry Wonderdraft freshwater colours, and overrides win', () => {
    expect(resolveLook('adventure', {}).freshwaterColour).toBe('#8dc0c565');
    expect(resolveLook('black-white', {}).freshwaterColour).toBe('#ffffff00');
    expect(resolveLook('adventure', { freshwaterOutlineWidth: 99, freshwaterColour: '#112233' }).freshwaterOutlineWidth).toBe(12);
    expect(resolveLook('adventure', { freshwaterColour: '#112233' }).freshwaterColour).toBe('#112233ff');
  });
});

describe('freshwater automation commands', () => {
  it('registers every command with a schema', () => {
    const names = registry.schema().map((c) => c.name);
    for (const n of ['freshwater.paint', 'freshwater.erase', 'lake.add', 'freshwater.clear', 'freshwater.get']) expect(names).toContain(n);
  });

  it('validates before running', async () => {
    await expect(batch([{ name: 'lake.add', args: { x: 1 } }])).rejects.toThrow(/y/);
    await expect(batch([{ name: 'lake.add', args: { x: 1, y: 1, size: 5 } }])).rejects.toThrow();
  });

  it('lake.add places a deterministic lake as one undo step, on an older map too', async () => {
    editor = await open(oldDoc());
    const a = await run('lake.add', { x: 1500, y: 900, size: 400, roughness: 0.6, detail: 0.5, seed: 11 });
    expect(a.changed).toBe(true);
    expect(a.layerId).toBe(FRESHWATER_LAYER_ID);
    expect(a.tiles).toBeGreaterThan(0);
    expect(fresh()!.sample(1500, 900)).toBe(255);
    const sum = fresh()!.checksum();
    await editor.undo();
    expect(fresh()!.tileCount).toBe(0);
    await editor.redo();
    expect(fresh()!.checksum()).toBe(sum);

    // Same arguments on a fresh map = same bytes.
    editor = await open(createDocument({ mode: 'atlas', width: 4096, height: 2048 }));
    await run('lake.add', { x: 1500, y: 900, size: 400, roughness: 0.6, detail: 0.5, seed: 11 });
    expect(fresh()!.checksum()).toBe(sum);
  });

  it('freshwater.paint / erase stroke the mask whatever layer is active, one step each', async () => {
    editor.setActiveLayer('land');
    const p = await run('freshwater.paint', { points: line(500, 500, 1500, 700), size: 80 });
    expect(p.tiles).toBeGreaterThan(0);
    expect(fresh()!.sample(1000, 600)).toBe(255);
    expect(editor.raster.get('land')!.tileCount).toBe(0);
    const painted = fresh()!.checksum();
    await run('freshwater.erase', { points: line(900, 400, 1100, 800), size: 200, hardness: 1 });
    expect(fresh()!.sample(1000, 600)).toBe(0);
    await editor.undo();
    expect(fresh()!.checksum()).toBe(painted);
    await editor.undo();
    expect(fresh()!.tileCount).toBe(0);
  });

  it('a batch is one undo step; freshwater.clear empties the mask in one step', async () => {
    await batch([
      { name: 'lake.add', args: { x: 800, y: 800, size: 300, seed: 1 } },
      { name: 'lake.add', args: { x: 2400, y: 1000, size: 300, seed: 2 } },
    ]);
    const both = fresh()!.checksum();
    expect((await run('freshwater.get')).checksum).toBe(both);
    const c = await run('freshwater.clear');
    expect(c).toMatchObject({ changed: true, tiles: 0 });
    await editor.undo();
    expect(fresh()!.checksum()).toBe(both);
    await editor.undo();
    expect(fresh()!.tileCount).toBe(0);
  });

  it('refuses a locked layer and battlemaps', async () => {
    await editor.setLayer(FRESHWATER_LAYER_ID, { locked: true });
    await expect(run('lake.add', { x: 800, y: 800 })).rejects.toThrow(/locked/);
    editor = await open(createDocument({ mode: 'battlemap', width: 2048, height: 2048 }));
    await expect(run('lake.add', { x: 800, y: 800 })).rejects.toThrow(/battlemap/);
  });
});
