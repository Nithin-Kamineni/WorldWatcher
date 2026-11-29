import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { allLayers, createDocument } from '../document/createDocument';
import type { PathItem } from '../document/vector';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { pathSelection } from '../vector/pathSelection';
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
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'atlas', width: 4096, height: 4096 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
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
const paths = () => editor.doc.paths as readonly PathItem[];
const lastLabel = () => {
  const s = editor.history.snapshot();
  return s.labels[s.cursor - 1];
};

const NAMES = ['path.add', 'path.update', 'path.remove', 'path.list', 'path.insertPoint', 'path.deletePoint', 'path.movePoint', 'path.split', 'path.join', 'path.reverse', 'path.select'];

describe('path automation commands', () => {
  it('registers every command with a schema, and validates before running', async () => {
    const names = registry.schema().map((c) => c.name);
    for (const n of NAMES) expect(names).toContain(n);
    await expect(batch([{ name: 'path.add', args: { points: [1, 2] } }])).rejects.toThrow();
    await expect(batch([{ name: 'path.add', args: { points: [0, 0, 10, 10], style: 'sparkly' } }])).rejects.toThrow();
    await expect(batch([{ name: 'path.add', args: { points: [0, 0, 10, 10], colour: 'red!!!' } }])).rejects.toThrow();
  });

  it('path.add uses the tool look, makes a Paths layer, one "Draw path" step; list/update/remove', async () => {
    const p = await run('path.add', { points: [0, 0, 100, 0, 200, 50] });
    expect(p).toMatchObject({ style: 'dashed', width: 3, colour: '#3b2a1a', pointCount: 3 });
    expect(allLayers(editor.doc).find((l) => l.id === p.layer)?.kind).toBe('paths');
    expect(lastLabel()).toContain('Draw path');
    const road = await run('path.add', { points: [0, 500, 400, 500], style: 'road', colour: '#ffffff', width: 40, roughness: 0.5, seed: 7, overObjects: true });
    expect(road).toMatchObject({ style: 'road', width: 40, roughness: 0.5, seed: 7, overObjects: true });
    await expect(run('path.add', { points: [0, 0, 1, 1], closed: true })).rejects.toThrow(/3 points/);

    const list = await run('path.list', { bbox: { x: -10, y: 400, width: 500, height: 200 } });
    expect(list.total).toBe(1);
    expect((list.paths as PathItem[])[0].id).toBe(road.id);

    const upd = await run('path.update', { id: road.id, style: 'cobble', closed: false, z: 2 });
    expect(upd).toMatchObject({ style: 'cobble', z: 2 });
    expect(lastLabel()).toContain('Edit path');
    await expect(run('path.update', { id: 'nope', width: 3 })).rejects.toThrow(/No path/);

    expect(await run('path.remove', { ids: [road.id as string, 'unknown'] })).toEqual({ removed: 1, remaining: 1 });
    await editor.undo();
    expect(paths()).toHaveLength(2);
  });

  it('point edits, split, join, reverse and select', async () => {
    const p = await run('path.add', { points: [0, 0, 200, 0, 400, 0] });
    const id = p.id as string;
    expect(await run('path.insertPoint', { id, x: 100, y: 5 })).toEqual({ index: 1, pointCount: 4 });
    expect(lastLabel()).toContain('Insert point');
    expect(await run('path.insertPoint', { id, x: 500, y: 0, after: 3 })).toEqual({ index: 4, pointCount: 5 });
    expect(await run('path.deletePoint', { id, index: 4 })).toEqual({ deleted: 'point', pointCount: 4 });
    await expect(run('path.deletePoint', { id, index: 9 })).rejects.toThrow(/out of range/);
    const moved = await run('path.movePoint', { id, index: 0, x: -10, y: 3 });
    expect((moved.points as number[]).slice(0, 2)).toEqual([-10, 3]);
    expect(lastLabel()).toContain('Move point');

    await expect(run('path.split', { id, index: 0 })).rejects.toThrow(/end point/);
    const split = await run('path.split', { id, index: 2 });
    expect(split.ids as string[]).toHaveLength(2);
    expect((split.ids as string[])[0]).toBe(id);
    expect(paths()).toHaveLength(2);

    const joined = await run('path.join', { id });
    expect(joined).toMatchObject({ id, removed: [(split.ids as string[])[1]], pointCount: 4 }); // welded
    expect(lastLabel()).toContain('Join paths');
    await expect(run('path.join', { id })).rejects.toThrow(/no other open path/);

    const rev = await run('path.reverse', { id });
    expect((rev.points as number[]).slice(0, 2)).toEqual([400, 0]);

    expect(await run('path.select', { id, point: 1 })).toEqual({ selected: { id, point: 1 } });
    expect(pathSelection(editor).id).toBe(id);
    expect((await run('path.list')).selected).toEqual({ id, point: 1 });
    expect(await run('path.select', { id: null })).toEqual({ selected: null });
    expect(pathSelection(editor).id).toBeNull();
  });

  it('a batch is ONE undo step', async () => {
    const res = await batch([
      { name: 'path.add', args: { points: [0, 0, 100, 0] } },
      { name: 'path.add', args: { points: [100, 0, 200, 0] } },
    ]);
    expect(res.ok).toBe(true);
    const id = (res.results[0].result as { id: string }).id;
    await batch([
      { name: 'path.join', args: { id } },
      { name: 'path.reverse', args: { id } },
    ]);
    expect(paths()).toHaveLength(1);
    await editor.undo();
    expect(paths()).toHaveLength(2);
  });
});
