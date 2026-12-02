import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { mapViewState } from '../view/mapView';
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

async function run(name: string, args: Record<string, unknown> = {}) {
  const r = await registry.runBatch(host, [{ name, args }]);
  return r;
}

beforeEach(async () => {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'atlas', width: 2048, height: 1024 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 64 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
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
  } as unknown as AutomationHost;
});

describe('climate commands (Plan 12 S4)', () => {
  it('view.set / view.get are UI state only - no undo step, no document change', async () => {
    const doc = editor.doc;
    const r = await run('view.set', { view: 'climate', climateMap: 'temperature', month: 'jan' });
    expect(r.ok).toBe(true);
    expect(r.results[0].result).toMatchObject({ view: 'climate', climateMap: 'temperature', month: 'jan', dataMode: 'temperature', hiddenLayerKinds: ['regions', 'pins'] });
    expect(editor.doc).toBe(doc);
    expect(editor.history.canUndo).toBe(false);
    const g = await run('view.get');
    expect(g.results[0].result).toMatchObject({ view: 'climate', climate: false });
    expect(mapViewState(editor).view).toBe('climate');
    await expect(run('view.set', { view: 'nope' })).rejects.toThrow(/must be one of/);
  });

  it('climate.at and seasons.set need a world climate', async () => {
    const a = await run('climate.at', { x: 10, y: 10 });
    expect(a.ok).toBe(false);
    expect(a.error).toMatch(/no world climate/);
    expect((await run('seasons.set', { season: 'winter' })).ok).toBe(false);
    expect((await run('seasons.set', { season: 'off' })).ok).toBe(true);
  });

  it('declare that they write nothing', () => {
    for (const n of ['climate.at', 'view.set', 'view.get', 'seasons.set']) expect(registry.writesOf(n), n).toEqual([]);
  });
});
